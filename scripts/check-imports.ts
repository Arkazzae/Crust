import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium, type Page } from '@playwright/test'
import { preview } from 'vite'

// Use explicitly supplied local files only. Run each import in an empty library
// with no network beyond the preview. Neither source nor audio goes in the report.
function* files(path: string): Generator<string> {
  if (statSync(path).isFile()) {
    if (/\.(m?js|strudel|txt)$/i.test(path)) yield path
    return
  }
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.isSymbolicLink()) continue
    if (entry.isFile() || entry.isDirectory()) yield* files(join(path, entry.name))
  }
}

async function render(page: Page) {
  await page.locator('#settings summary').click()
  await page.locator('#export-audio').click()
  await page.locator('#export-format').selectOption('wav')
  await page.locator('#export-quality').selectOption('16')
  await page.locator('#export-tail').fill('0')
  await page.locator('#export-normalize').uncheck()
  const master = await page.locator('#export-master-state').innerText()
  const download = page.waitForEvent('download', { timeout: 90000 }).catch(() => undefined)
  await page.locator('#start-export').click()
  await page.waitForFunction(() => {
    const status = document.getElementById('export-status')
    return status?.textContent && !document.querySelector('#start-export:disabled')
  }, undefined, { timeout: 90000 })
  const status = await page.locator('#export-status').innerText()
  if (!status.startsWith('Exported')) throw new Error(status)
  const file = await download
  if (!file) throw new Error('No WAV download.')
  // Crust's 16-bit stereo WAV writer puts PCM immediately after the 44-byte header.
  const bytes = readFileSync(await file.path())
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.readUInt16LE(34) !== 16 ||
    bytes.readUInt32LE(40) !== bytes.length - 44) throw new Error('Bad WAV header.')
  let peak = 0
  for (let i = 44; i < bytes.length; i += 2) peak = Math.max(peak, Math.abs(bytes.readInt16LE(i)))
  return { master, seconds: (bytes.length - 44) / bytes.readUInt32LE(28), peak: peak / 32768 }
}

async function check(page: Page, path: string, url: string) {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(12000)
  await page.route('**/*', route => route.request().url().startsWith(url) ? route.continue() : route.abort())
  await page.goto(url)
  const first = page.locator('.track').first()
  await first.waitFor()
  const id = await first.getAttribute('data-track-id')
  await page.locator('#file').setInputFiles(resolve(path))
  const opened = () => page.waitForFunction(before =>
    document.querySelector('.track')?.getAttribute('data-track-id') !== before, id)
  await page.waitForFunction(before => document.querySelector('#problem[open], #midi-dialog[open]') ||
    document.querySelector('.track')?.getAttribute('data-track-id') !== before, id)
  if (await page.locator('#problem').isVisible()) {
    return { result: 'rejected', issue: await page.locator('#problem-message').innerText() }
  }
  const converted = await page.locator('#midi-dialog').isVisible()
  const summary = converted ? await page.locator('#midi-summary').innerText() : undefined
  const changes = converted ? await page.locator('#midi-changes li').allTextContents() : []
  if (converted) {
    await page.locator('#confirm-midi').click()
    await opened()
  }
  const tracks = await page.locator('.track').count()
  const project = { mode: converted ? 'converted' : 'native', tracks, summary, changes }
  if (await page.locator('#sounds-note').isVisible()) {
    return { ...project, result: 'needs-samples', issue: await page.locator('#sounds-text').innerText() }
  }
  const audio = await render(page)
  if (errors.length) throw new Error(errors.join(' / '))
  return { ...project, result: audio.peak > 0 ? 'signal' : 'silent', ...audio }
}

const paths = [...new Set(process.argv.slice(2).flatMap(path => [...files(path)]))]
if (!paths.length) throw new Error('Pass local Strudel files or folders to node scripts/check-imports.ts.')
const server = await preview({ preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error' })
try {
  const url = server.resolvedUrls!.local[0]
  const browser = await chromium.launch()
  try {
    const counts = new Map<string, number>()
    for (const path of paths) {
      const page = await browser.newPage({ serviceWorkers: 'block' })
      try {
        const row = await check(page, path, url).catch(error => ({ result: 'error', issue: String(error).split('\n')[0] }))
        counts.set(row.result, (counts.get(row.result) ?? 0) + 1)
        console.log(JSON.stringify({ file: path, ...row }))
      } finally {
        await page.close()
      }
    }
    console.error(JSON.stringify({ files: paths.length, ...Object.fromEntries(counts) }))
    if (counts.get('signal') !== paths.length) process.exitCode = 1
  } finally { await browser.close() }
} finally { await server.close() }
