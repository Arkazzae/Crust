import { full, velocityCall } from '../project/grid.ts'
import { instrument } from '../project/instruments.ts'
import { integers, limits, perBar, ranges, SourceError, synths, type Parameter } from '../project/read.ts'
import { keyMidi, sampleOf } from '../project/sounds.ts'
import { emptyCounts, placeChanges, placeNotes, stepsFor, type TimedNote } from './place.ts'
import { readStrudel } from './strudel.ts'

type Settings = Partial<Record<Parameter, number>>
type Sound = { synth: string, defaults?: Settings }
type Hit = TimedNote & { settings: Settings }
type Part = Sound & { name: string, notes: Hit[] }
export type Conversion = { source: string, changes: string[] }

const drums = new Map<string, Sound>([
  ['bd', { synth: 'sbd', defaults: instrument('kick').controls }],
  ['sd', { synth: 'pink', defaults: { decay: 0.13, sustain: 0, release: 0.04, hpf: 650, gain: 0.45 } }],
  ['hh', { synth: 'white', defaults: instrument('hat').controls }],
  ['oh', { synth: 'white', defaults: { decay: 0.24, sustain: 0, release: 0.12, hpf: 5500, gain: 0.22 } }],
  ['cp', { synth: 'clap' }], ['cb', { synth: 'cowbell' }], ['rim', { synth: 'woodblock' }],
  ['cr', { synth: 'clash' }], ['rd', { synth: 'hihat' }], ['sh', { synth: 'shaker_small' }],
  ['lt', { synth: 'conga' }], ['mt', { synth: 'conga' }], ['ht', { synth: 'conga' }],
])
const alternate = new Map([['kick', 'bd'], ['snare', 'sd'], ['hat', 'hh'], ['ch', 'hh'], ['openhat', 'oh']])
const synthAliases = new Map([['saw', 'sawtooth'], ['tri', 'triangle'], ['sin', 'sine'], ['sqr', 'square'], ['noise', 'white']])

function soundFor(name: string, pitched: boolean): Sound {
  if ((synths as readonly string[]).includes(name) || sampleOf(name)) return { synth: name }
  const short = name.split('_').at(-1)!
  const drum = drums.get(alternate.get(short) ?? short)
  if (drum) return drum
  const synth = synthAliases.get(name)
  if (synth) return { synth }
  const kind = instrument(/bass/.test(name) ? 'bass' : /string|pad|choir/.test(name) ? 'pad'
    : /bell|vibe/.test(name) ? 'bell' : /pluck|guitar/.test(name) ? 'pluck' : pitched ? 'keys' : 'hat')
  return { synth: kind.synth, defaults: kind.controls }
}

function pitchOf(note: unknown) {
  if (typeof note === 'number') return note
  if (typeof note !== 'string') return
  const [, name, sharps, octave] = /^([a-g])([#b]{0,3})(-?\d{1,2})$/i.exec(note) ?? []
  if (name) return keyMidi(name + '0')! + Number(octave) * 12 + (sharps[0] === '#' ? 1 : -1) * sharps.length
  return keyMidi(/^[a-g][#b]?$/i.test(note) ? note + '4' : note)
}

const chords = new Map<string, number[]>([
  ['', [0, 4, 7]], ['maj', [0, 4, 7]], ['m', [0, 3, 7]], ['min', [0, 3, 7]],
  ['7', [0, 4, 7, 10]], ['maj7', [0, 4, 7, 11]], ['M7', [0, 4, 7, 11]], ['m7', [0, 3, 7, 10]],
  ['min7', [0, 3, 7, 10]], ['dim', [0, 3, 6]], ['dim7', [0, 3, 6, 9]], ['aug', [0, 4, 8]],
  ['sus2', [0, 2, 7]], ['sus4', [0, 5, 7]], ['6', [0, 4, 7, 9]], ['m6', [0, 3, 7, 9]],
])

function pitchesOf(value: Record<string, unknown>, changes: Set<string>) {
  if (value.chord !== undefined) {
    const [, root, kind] = /^([a-g][#b]?)(.*)$/i.exec(String(value.chord)) ?? []
    const offsets = chords.get(kind)
    if (!offsets) throw new Error(`Unsupported chord “${value.chord}”.`)
    const notes = offsets.map(offset => keyMidi(root + '4')! + offset)
    changes.add('Chord symbols use simple root-position voicings.')
    if (value.n === undefined) return notes
    const degree = Number(value.n)
    if (!Number.isInteger(degree)) throw new Error('Use whole chord degrees.')
    return [notes[((degree % notes.length) + notes.length) % notes.length] + 12 * Math.floor(degree / notes.length)]
  }
  return [value.note === undefined ? 36 : pitchOf(value.note)]
}

// Core stores controls under their long names, including the fields of a colon-separated control.
const studio = new Map<string, Parameter>([
  ['cutoff', 'lpf'], ['resonance', 'lpq'], ['hcutoff', 'hpf'], ['fmi', 'fm'], ['phaserrate', 'phaser'],
  ['bandf', 'bpf'], ['bandq', 'bpq'], ['size', 'roomsize'],
])

function settingsOf(value: Record<string, unknown>, changes: Set<string>) {
  const settings: Settings = {}
  for (const [key, amount] of Object.entries(value)) {
    const name = studio.get(key) ?? key
    if (!Object.hasOwn(ranges, name) || amount === undefined) continue
    const control = name as Parameter
    const [min, max] = ranges[control]
    if (typeof amount !== 'number' || !Number.isFinite(amount) || integers.includes(control) && !Number.isInteger(amount)
      || control === 'gain' && (amount > 32 || amount < 0) || control === 'lpf' && amount > 40000) {
      throw new Error(`.${control}() needs a number between ${min} and ${max}.`)
    }
    settings[control] = Math.max(min, Math.min(max, amount))
    if (settings[control] !== amount) changes.add(`Limited .${control}() to the Studio range of ${min} to ${max}.`)
  }
  if (value.chord === undefined && value.n !== undefined && value.n !== 0) changes.add('Sample numbers use the first take of each sound.')
  return settings
}

function writePart(part: Part, bars: number, counts: ReturnType<typeof emptyCounts> & { moved: number }, changes: Set<string>) {
  const { notes, synth, defaults } = part
  const params = new Set(notes.flatMap(note => Object.keys(note.settings) as Parameter[]))
  const values: Partial<Record<Parameter, number | string>> = { ...defaults }
  for (const key of params) {
    if (key === 'gain') continue
    const first = notes.find(note => note.settings[key] !== undefined)!.settings[key]!
    const levels = Array<number>(bars).fill(first)
    for (const note of notes) levels[Math.floor(note.start / 32)] = note.settings[key] ?? first
    const changing = perBar.includes(key) && levels.some(level => level !== first)
    if (notes.some(note => note.settings[key] !== (changing ? levels[Math.floor(note.start / 32)] : first))) {
      changes.add(`Simplified changes to .${key}() on ${part.name}.`)
    }
    values[key] = changing ? `<${levels.map(n => Number(n.toFixed(6))).join(' ')}>` : first
  }
  if (params.has('gain')) {
    const peak = Math.max(...notes.map(note => note.settings.gain ?? 1))
    values.gain = peak
    for (const note of notes) note.velocity *= (note.settings.gain ?? 1) / peak
  }
  counts.moved += notes.filter(note => !Number.isInteger(note.start) || !Number.isInteger(note.end)).length
  if (notes.some(note => Math.abs(note.velocity - Math.round(note.velocity * 100) / 100) > 1e-8)) {
    changes.add('Note velocities rounded to two decimal places.')
  }
  const grid = placeNotes(notes, bars, stepsFor(notes), counts)
  const pattern = '<' + grid.map(bar => `[${bar.tokens.join(' ')}]`).join(' ') + '>'
  const calls = Object.entries(values).map(([key, value]) => `.${key}(${JSON.stringify(value)})`).join('')
  return `// ${part.name}\n  note("${pattern}")${full(grid) ? '' : velocityCall(grid)}.s("${synth}")${calls}`
}

// Query only the chosen cycles. The result is ordinary Studio source, validated
// again by score() before it can replace an applied project.
export function convertStrudel(text: string, fallback: string): Conversion {
  const { layers, changes, bars, bpm } = readStrudel(text)
  const parts: Part[] = []
  let events = 0
  for (const layer of layers) {
    const sounds = new Map<string, Part>()
    try {
      for (let bar = 0; bar < bars; bar++) {
        for (const hap of layer.pattern.queryArc(bar, bar + 1, { propagateExceptions: true })) {
          if (!hap.hasOnset()) continue
          const value: Record<string, unknown> = hap.value
          if (value?.gain === 0 || value?.velocity === 0) continue
          if (!value || typeof value !== 'object' || value.note === undefined && value.s === undefined && value.chord === undefined) {
            throw new Error('Choose a sound with s() or pitches with note() or n().scale().')
          }
          const name = String(value.s ?? 'sine').toLowerCase()
          if (!/^[a-z0-9_-]{1,96}$/.test(name)) throw new Error('Check the sound name.')
          const start = Number(hap.whole.begin) * 32
          const end = start + Number(hap.duration) * 32 * Number(value.clip ?? value.legato ?? 1)
          const velocity = Number(value.velocity ?? 1)
          if (!(start >= 0 && start < bars * 32 && end > start && Number.isFinite(end) && velocity >= 0 && velocity <= 8)) {
            throw new Error('Check the note lengths and velocities.')
          }
          if (velocity > 1) changes.add('Limited velocities above 1.')
          if (!velocity) continue
          const id = `${value.layer ?? ''}/${name}`
          let part = sounds.get(id)
          if (!part) {
            const sound = soundFor(name, value.note !== undefined || value.chord !== undefined)
            if (name !== sound.synth) changes.add(`${name} plays on ${sound.synth}.`)
            part = { ...sound, name: layer.name || name, notes: [] }
            sounds.set(id, part)
          }
          const settings = settingsOf(value, changes)
          for (const pitch of pitchesOf(value, changes)) {
            if (pitch === undefined || !Number.isInteger(pitch) || pitch < -12 || pitch > 143) {
              throw new Error('Check the note names and octave range.')
            }
            if (++events > limits.events * 8) throw new Error('Use fewer events in the imported pattern.')
            part.notes.push({ pitch, start, end, velocity: Math.min(1, velocity), settings })
          }
        }
      }
    } catch (error) {
      throw new SourceError(error instanceof Error ? error.message : 'Check this layer.', layer.span)
    }
    for (const part of sounds.values()) parts.push(part)
  }
  if (!parts.length) throw new Error('No playable notes in this pattern.')
  if (parts.length > 8) {
    const kept = new Set([...parts].sort((a, b) => b.notes.length - a.notes.length).slice(0, 8))
    changes.add(`Kept the 8 busiest tracks. Left out ${parts.length - 8}.`)
    const selected = parts.filter(part => kept.has(part))
    parts.splice(0, parts.length, ...selected)
  }
  const used = new Set<string>()
  const counts = { ...emptyCounts(), moved: 0 }
  const tracks = parts.map(part => {
    const base = part.name.slice(0, 58)
    part.name = base
    for (let i = 2; used.has(part.name); i++) part.name = base + ' ' + i
    used.add(part.name)
    return writePart(part, bars, counts, changes)
  })
  const title = (text.match(/^\uFEFF?\/\/[ \t]*([^\r\n]+)/)?.[1] ?? fallback)
    .replace(/[\x00-\x1f\u2028\u2029]/g, ' ').trim().slice(0, 80) || 'Untitled'
  const source = `// ${title}\nsetcpm(${bpm / 4})\n\nstack(\n  ${tracks.join(',\n\n  ')}\n)\n`
  return { source, changes: [...changes, ...placeChanges(counts, bars)] }
}
