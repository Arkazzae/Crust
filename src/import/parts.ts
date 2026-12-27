import { stack, type Pattern } from '@strudel/core'
import { bounded } from './notation.ts'

export type Music = { pattern: Pattern, cost: number }
export type Scalar = string | number

export function together(parts: Music[]): Music {
  const cost = bounded(parts.reduce((sum, item) => sum + item.cost, 0))
  // Keep different instruments playing the same synth on separate Studio tracks.
  const voices = parts.map(({ pattern }, i) => pattern.withValue(value =>
    typeof value === 'object' && !Array.isArray(value) ? { ...value, layer: i + '/' + (value.layer ?? '') } : value))
  return { pattern: stack(...voices), cost }
}

// Select only pre-parsed entries. Keys in the pattern never access JS properties.
export function pick(base: Music, kind: string, entries: Map<string, Music>, indexed: boolean): Music {
  if (!entries.size) throw new Error('Provide at least one section to choose from.')
  const cost = bounded(base.cost + Math.max(...[...entries.values()].map(item => item.cost)))
  const selected = base.pattern.fmap(index => {
    const n = Math.round(Number(index))
    const key = !indexed ? index : kind === 'pickmod' ? ((n % entries.size) + entries.size) % entries.size
      : Math.max(0, Math.min(entries.size - 1, n))
    const item = entries.get(String(key))
    if (!item) throw new Error('The pattern selects a missing section.')
    return item.pattern
  })
  const pattern = kind === 'pickOut' ? selected.outerJoin()
    : kind === 'pick' || kind === 'pickmod' ? selected.innerJoin() : selected.restartJoin()
  return { pattern, cost }
}

// Compound events can carry one field per control. Preserve the controls already
// attached to the event on the first field.
export function field(base: Music, index: number, fallback: Scalar): Music {
  return { ...base, pattern: base.pattern.fmap(event => {
    const obj = event && typeof event === 'object' && 'value' in event ? event : undefined
    const raw = obj ? obj.value : event
    const value = Array.isArray(raw) ? raw[index] ?? fallback : index ? fallback : raw
    return obj && !index ? { ...obj, value } : value
  }) }
}

export function stringPart(base: Music, index: number, tuning: number[]): Music {
  if (!Number.isInteger(index) || tuning[index] === undefined) throw new Error('Check the string number and tuning.')
  return { ...base, pattern: base.pattern.filterValues(value => Array.isArray(value) && value[index] !== 'x')
    .fmap(value => ({ note: tuning[index] + Number((value as unknown[])[index]) })) }
}

export function chordScale(base: Music): Music {
  return { ...base, pattern: base.pattern.fmap(value => {
    const text = String(value)
    return text.endsWith('m') ? [text.slice(0, -1), 'minor'] : [text, 'major']
  }) }
}

/** Add scale degrees while keeping the accidentals on the original degree. */
export function addDegree(base: Music, delta: Music): Music {
  const steps = base.pattern.fmap(item => {
    const obj = item && typeof item === 'object' ? item : undefined
    const raw = obj && 'n' in obj ? obj.n : obj && 'value' in obj ? obj.value : item
    const [, degree, accidentals] = /^(-?\d+)([#b]*)$/.exec(String(raw)) ?? []
    if (!degree) throw new Error('Expected a scale degree.')
    return { degree: Number(degree), accidentals, obj }
  }).add(delta.pattern.fmap(degree => ({ degree })))
  return { cost: bounded(base.cost + delta.cost), pattern: steps.fmap(v => {
    const { degree, accidentals, obj } = v as { degree: number, accidentals: string, obj?: object }
    const result = String(degree) + accidentals
    return obj ? { ...obj, ['n' in obj ? 'n' : 'value']: result } : result
  }) }
}

// An import freezes a finite run of the transition table. No persistent state,
// random generator or event callbacks from the source survive the conversion.
export function transitions(base: Music, table: number[][]): Music {
  if (!table.length || table.length > 32 || table.some(row => row.length !== table.length ||
    row.some(n => n < 0 || n > 1))) {
    throw new Error('Check the transition probabilities.')
  }
  const states = [0]
  return { ...base, pattern: base.pattern.withHap(hap => {
    const i = Math.floor(Number(hap.whole.begin))
    if (i < 0 || i > 4096) throw new Error('Transition index out of range.')
    while (states.length <= i) {
      let r = Number(hap.value)
      const row = table[states.at(-1)!]
      const next = row.findIndex(n => (r -= n) < 0)
      // The table is cumulative. A draw past the final threshold stays put.
      states.push(next < 0 ? states.at(-1)! : next)
    }
    return hap.withValue(() => states[i])
  }) }
}
