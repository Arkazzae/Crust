import type { Addition, Arrangement, ArrangedTrack, Replacement } from '../import/arrange.ts'
import { sampleOf } from '../project/sounds.ts'
import { instrument } from '../project/instruments.ts'
import { score, type Score } from '../audio/score.ts'
import { create, get } from './dom.ts'

const plural = (count: number, one: string) => `${count} ${count === 1 ? one : one + 's'}`

type Shown = {
  title: string
  summary: string
  tracks: ArrangedTrack[]
  changes: string[]
  note: string
  confirm: string
  original?: () => void
  parts?: { label?: string, names: string[], chosen: number, choose(part: number): void }
}

// One dialog shows what a MIDI file or Strudel pattern becomes before anything is written. Nothing changes until confirmation.
function show(shown: Shown, confirm: () => void) {
  const dialog = get<HTMLDialogElement>('midi-dialog')
  get('midi-title').textContent = shown.title
  get('midi-summary').textContent = shown.summary
  get('midi-tracks').querySelector('tbody')!.replaceChildren(...shown.tracks.map(track => {
    const row = create('tr')
    row.append(create('td', '', track.name), create('td', '', track.instrument),
      create('td', '', String(track.notes)), create('td', '', `${track.steps} steps`))
    return row
  }))
  const changes = shown.changes.length ? shown.changes : ['No timing or instrument changes to report.']
  get('midi-changes').replaceChildren(...changes.map(text => create('li', '', text)))
  get('midi-note').textContent = shown.note
  get('confirm-midi').textContent = shown.confirm
  const field = get('midi-part-field')
  const select = get<HTMLSelectElement>('midi-part')
  field.hidden = !shown.parts || shown.parts.names.length < 2
  if (shown.parts) {
    const { names, chosen, choose } = shown.parts
    field.querySelector('span')!.textContent = shown.parts.label ?? 'Part'
    select.replaceChildren(...names.map((name, i) => {
      const option = create('option', '', name)
      option.value = String(i)
      return option
    }))
    select.value = String(chosen)
    select.onchange = () => choose(Number(select.value))
  } else select.onchange = null
  const original = get('save-original')
  original.hidden = !shown.original
  original.onclick = shown.original ?? null
  get('cancel-midi').onclick = () => dialog.close()
  get('confirm-midi').onclick = () => {
    dialog.close()
    confirm()
  }
  dialog.onclose = () => {
    if (dialog.open) return
    original.onclick = select.onchange = get('confirm-midi').onclick = null
  }
  if (!dialog.open) dialog.showModal()
}

const exactly = (exact: number, total: number) => `${exact} of ${plural(total, 'note')} play exactly as written`

export function showMidi(plan: Arrangement, open: () => void) {
  show({
    title: `Import ${plan.title}`,
    summary: `${+plan.bpm.toFixed(2)} BPM · ${plural(plan.bars, 'bar')} · ${plural(plan.tracks.length, 'track')} · ${exactly(plan.exact, plan.total)}`,
    tracks: plan.tracks, changes: plan.changes, confirm: 'Open as new project',
    note: 'Each track starts at its instrument’s volume, with velocities measured against its loudest note. The file opens as a new project, and the current one stays in your local projects.',
  }, open)
}

export function showAddition(plan: Addition, add: () => void) {
  const count = plan.tracks.length
  show({
    title: `Add ${plan.title}`,
    summary: `${+plan.bpm.toFixed(2)} BPM · ${plural(plan.bars, 'bar')} · ${plural(count, 'new track')} · ${exactly(plan.exact, plan.total)}`,
    tracks: plan.tracks, changes: plan.changes, confirm: count === 1 ? 'Add 1 track' : `Add ${count} tracks`,
    note: 'The new tracks join this project at its tempo and length, each at its instrument’s volume. Undo removes them all at once.',
  }, add)
}

/** The part menu shows again with the new choice, so the summary always matches the part that will be written. */
export function showReplacement(plan: Replacement, track: { name: string, sound: string }, choose: (part: number) => void,
  replace: () => void) {
  show({
    title: `Replace the notes of ${track.name}`,
    summary: `${+plan.bpm.toFixed(2)} BPM · ${plural(plan.bars.length, 'bar')} · ${exactly(plan.exact, plan.total)}`,
    tracks: [{ name: track.name, instrument: track.sound, notes: plan.total, steps: plan.count }],
    changes: plan.changes, confirm: 'Replace notes',
    note: `${track.name} keeps its sound, devices and volume. Its notes and velocities come from the file. Undo brings back the old ones.`,
    parts: { names: plan.parts, chosen: plan.part, choose },
  }, replace)
}

// Community scripts often reference sound packs. Offer a local mix alongside
// the sampled version. Both use the same notes, timing and explicit controls.
function localMix(project: Score, changes: string[]) {
  let source = project.source
  const replacements = new Set<string>()
  for (const track of project.tracks.slice().reverse()) {
    const sample = sampleOf(track.synth)
    if (!sample) continue
    const kind = instrument(sample.pitched ? /bell|vibra/.test(sample.name) ? 'bell' : 'keys'
      : sample.name === 'bassdrum1' ? 'kick' : 'hat')
    const synth = /snare|clap|conga|woodblock/.test(sample.name) ? 'pink' : kind.synth
    const calls = Object.entries(kind.controls).filter(([key]) => !Object.hasOwn(track.controls, key))
      .map(([key, value]) => `.${key}(${value})`).join('')
    const { start, end } = track.sound
    source = source.slice(0, start) + JSON.stringify(synth) + source.slice(end, track.end) + calls + source.slice(track.end)
    replacements.add(`${sample.name} plays on ${synth} offline.`)
  }
  if (replacements.size) return { project: score(source), changes: [...replacements, ...changes] }
}

export function showStrudel(plan: { project: Score, changes: string[] }, draft: boolean,
  original: () => void, confirm: (project: Score) => void) {
  const local = localMix(plan.project, plan.changes)
  function review(chosen: number) {
    const { project, changes } = local && chosen === 0 ? local : plan
    show({
      title: 'Convert Strudel pattern',
      summary: `${+project.bpm.toFixed(2)} BPM · ${plural(project.length, 'bar')} · ${plural(project.tracks.length, 'track')}`,
      tracks: project.tracks.map(track => ({
        name: track.name, instrument: track.synth, notes: track.events.length, steps: track.grid![0].steps.length,
      })),
      parts: local ? { label: 'Sounds', names: ['Local synths', 'Include sampled instruments'], chosen, choose: review } : undefined,
      changes: draft ? changes : [...changes, 'Master limiter on to protect against peaks.'], original,
      confirm: draft ? 'Apply conversion' : 'Open as new project',
      note: `Studio will loop ${plural(project.length, 'bar')} of editable steps. ` +
        (draft ? 'Applying replaces the draft with Studio code. Save the original first to keep its rules.'
          : 'The converted copy opens as a new project. Your original file stays unchanged.'),
    }, () => confirm(project))
  }
  review(get<HTMLInputElement>('network-option').checked ? 1 : 0)
}
