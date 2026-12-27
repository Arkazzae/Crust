import { mini2ast, patternifyAST } from '@strudel/mini'
import { limits } from '../project/read.ts'

// Check the mini parser's tree before turning it into a Pattern. Even a short
// string can ask for millions of events, e.g. through nested repetitions.
type Atom = { type_: 'atom', source_: string }
type Group = { type_: 'pattern', source_: Part[], arguments_: { alignment: string, _steps?: boolean } }
type Element = { type_: 'element', source_: Part, options_: { weight: number, ops: Operation[] } }
type Part = Atom | Group | Element
type Operation =
  | { type_: 'replicate' | 'degradeBy', arguments_: { amount?: number } }
  | { type_: 'stretch', arguments_: { type: 'fast' | 'slow', amount: Part } }
  | { type_: 'tail', arguments_: { element: Part } }
  | { type_: 'bjorklund', arguments_: { pulse: Element, step: Element, rotation?: Element } }

export function bounded(cost: number) {
  if (!(cost > 0 && cost <= limits.cost)) throw new Error('Simplify the pattern or use fewer repeats.')
  return cost
}

export function factor(n: number) {
  if (!Number.isInteger(n) || n < 1 || n > 64) throw new Error('Use whole repeat counts and steps from 1 to 64.')
  return n
}

function amount(part: Part): number {
  if (part.type_ === 'element' && !part.options_.ops.length) return amount(part.source_)
  if (part.type_ === 'atom') return Number(part.source_)
  throw new Error('Use a fixed number for each rhythm parameter.')
}

function costOf(part: Part, depth = 0): number {
  if (depth > 24) throw new Error('Use fewer nested groups.')
  if (part.type_ === 'atom') {
    if (part.source_.length > 96) throw new Error('Use shorter names in mini notation.')
    return 1
  }
  if (part.type_ === 'pattern') {
    if (part.arguments_._steps || part.arguments_.alignment === 'polymeter') {
      throw new Error('Use square or angle brackets for groups.')
    }
    return bounded(part.source_.reduce((sum, child) => sum + costOf(child, depth + 1), 0))
  }
  if (part.type_ !== 'element') throw new Error('Unsupported mini notation.')
  let cost = costOf(part.source_, depth + 1)
  const { weight, ops } = part.options_
  if (!(weight >= 0.01 && weight <= 16384) || ops.length > 8) throw new Error('Simplify the step weights or modifiers.')
  for (const op of ops) {
    switch (op.type_) {
      case 'stretch': {
        const by = amount(op.arguments_.amount)
        if (!Number.isFinite(by) || by < 1 / 64 || by > 1024) throw new Error('Check the stretch factor.')
        cost *= Math.max(1, Math.ceil(op.arguments_.type === 'fast' ? by : 1 / by))
        break
      }
      case 'replicate': {
        const times = op.arguments_.amount
        if (!times || !Number.isInteger(times) || times < 1 || times > 128) throw new Error('Use 1 to 128 repeats.')
        cost *= times
        break
      }
      case 'bjorklund': {
        const { pulse, step, rotation } = op.arguments_
        const steps = factor(amount(step))
        if (factor(amount(pulse)) > steps || rotation && !Number.isSafeInteger(amount(rotation))) {
          throw new Error('Check the pulse count and rotation.')
        }
        cost *= steps
        break
      }
      case 'tail':
        cost *= costOf(op.arguments_.element, depth + 1)
        break
      case 'degradeBy': break
      default: throw new Error('Unsupported mini notation modifier.')
    }
  }
  return bounded(cost)
}

export function notation(text: string) {
  if (text.length > limits.notes || /["'\\]/.test(text)) throw new Error('Use a plain pattern of up to 20,000 characters.')
  const code = '"' + text + '"'
  const tree = mini2ast(code)
  const cost = costOf(tree as Part)
  return { pattern: patternifyAST(tree, code, undefined, -1), cost }
}
