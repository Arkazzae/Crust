import ImportWorker from '../import/community.worker.ts?worker'
import type { Result } from '../import/community.worker.ts'
import { score } from '../audio/score.ts'
import { limits, SourceError } from '../project/read.ts'

// Try the native reader first. Only an explicit import or Apply can start
// conversion, never a keystroke, project restore or Studio edit.
export async function communityPlan(text: string, title: string, original: unknown) {
  if (text.length > limits.source || !/\b(note|s|sound|n|stack|arrange|cat|seq|run|chord)\s*\(/.test(text)) throw original
  let worker: Worker
  try {
    worker = new ImportWorker()
  } catch { throw original }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const result = await new Promise<Result>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('The pattern took too long to convert. Try a shorter section.')), 5000)
      worker.onmessage = event => resolve(event.data)
      worker.onerror = event => { event.preventDefault(); reject(original) }
      worker.postMessage({ text, title })
    })
    if (!result) throw original
    if ('error' in result) {
      if (result.start === undefined || result.end === undefined) throw new Error(result.error)
      throw new SourceError(result.error, { start: result.start, end: result.end })
    }
    const project = score(result.source)
    if (project.tracks.some(track => !track.grid)) throw new Error('Could not fit this pattern on the step grid.')
    return { project, changes: result.changes }
  } finally {
    clearTimeout(timer)
    worker.terminate()
  }
}
