import { parse, type ArrowFunctionExpression, type Expression, type FunctionDeclaration, type Pattern as Parameter, type SpreadElement } from 'acorn'
import {
  arrange, controls, cosine, fastcat, irand, isControlName, Pattern, perlin, pure, rand, rand2, run, saw, silence, sine,
  slowcat, square, time, timeCat, tri,
} from '@strudel/core'
import { defaultBars, limits, maxBars, ranges, SourceError, tempoRange, type Span } from '../project/read.ts'
import '@strudel/tonal'
import { method, stackSelection, inputHandler } from './idioms.ts'
import { addDegree, transitions, chordScale, field, pick, stringPart, together, type Music, type Scalar } from './parts.ts'
import { bounded, factor, notation } from './notation.ts'

type Helper = { params: Parameter[], expression: Expression, env: Scope }
type Adapter = { adapter: string }
type Value = Scalar | Music | Value[] | Map<string, Value> | Helper | Adapter
type Scope = Map<string, Value>
type Argument = Expression | SpreadElement
type Layer = Music & { name: string, span: Span }

function scalar(value: Value): Scalar {
  if (typeof value !== 'number' && typeof value !== 'string') throw new Error('Use a fixed value here.')
  return value
}

function number(value?: Value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Use a fixed number here.')
  return value
}

const visual = new Set(['pianoroll', '_pianoroll', 'punchcard', '_punchcard', 'scope', '_scope', 'spectrum', '_spectrum',
  'spiral', '_spiral', 'color', 'ribbon', '_ribbon', 'markcss', 'fontFamily', 'log', 'logValues', 'theme'])
const aliases = new Set(['anchor', 'mode', 'dict', 'env', 'patt', 'vmod', 'lps', 'lpr', 'hpa', 'hpd', 'hpe', 'v', 'label',
  'chord', 'sound', 's', 'note', 'n', 'velocity', 'vel', 'ad', 'ar', 'adsr', 'att', 'dec', 'sus', 'rel',
  'cutoff', 'lp', 'ctf', 'hp', 'hcutoff', 'resonance', 'size', 'rsize', 'sz', 'delayfb', 'delayt', 'dt', 'dfb',
  'dist', 'fmi', 'lpa', 'lpd', 'lpe', 'ph', 'phaserrate', 'bandf', 'bandq', 'clip', 'legato'])
const combiners = new Set(['stack', 'cat', 'slowcat', 'fastcat', 'seq', 'sequence'])
// Registered names with a fixed local meaning. Their implementations are
// selected from this list, never constructed from a script function body.
const adapters = new Set(['split', 'gString', 'toscale', 'ati', 'fvi', 'pickRestart', 'as', 'addeg', 'at', 'rem',
  'timeconv', 'rebaser', 'markov', 'mykeys', 'addmytempo'])
const tempoCalls = new Set(['setcpm', 'setCpm', 'setcps', 'setCps', 'setbpm', 'setBpm'])

// This is a reader for a small expression language. No JavaScript evaluation,
// property lookup on user objects, external samples, imports or callbacks.
export function readStrudel(source: string) {
  if (source.length > limits.source) throw new Error('Use at most 240,000 characters.')
  const { body } = parse(source, { ecmaVersion: 2022, allowAwaitOutsideFunction: true })
  const changes = new Set<string>()
  const layers: Layer[] = []
  const scope: Scope = new Map(Object.entries({ sine, saw, tri, square, rand, rand2, cosine, time, perlin, silence })
    .map(([name, pattern]) => [name, { pattern, cost: 1 }]))
  const registered = new Map<string, Helper | Adapter>()
  const transforms: Value[] = []
  let voicings = 'ireal'
  let sections = false
  let input: 'keyboard' | 'MIDI' | undefined
  let bpm = 120
  let duration = 0
  let budget = 8192
  let characters = limits.source
  let total = 0
  let solo = false
  const named = new Map<string, number>()

  function music(value: Value): Music {
    if (typeof value === 'number') return { pattern: pure(number(value)), cost: 1 }
    if (typeof value === 'string') {
      characters -= value.length
      if (characters < 0) throw new Error('Too much repeated pattern text.')
      // Some scripts pass a two-word scale through cat().
      return notation(value.replace(/^([a-g][#b]?\d?) (major|minor)$/i, '$1:$2'))
    }
    if (Array.isArray(value)) return { pattern: pure(value.map(scalar)), cost: 1 }
    if (value instanceof Map || !('pattern' in value)) throw new Error('Choose a pattern or call the helper first.')
    return value
  }

  function apply(helper: Value | undefined, args: Value[], depth: number): Value {
    if (!helper || typeof helper !== 'object' || !('expression' in helper)) throw new Error('Use a pattern helper here.')
    const local = new Map(helper.env)
    helper.params.forEach((param, i) => {
      const id = param.type === 'AssignmentPattern' ? param.left : param
      const value = args[i] ?? (param.type === 'AssignmentPattern' ? read(param.right, local, depth + 1) : undefined)
      if (id.type !== 'Identifier' || value === undefined) throw new SourceError('Check the helper arguments.', param)
      local.set(id.name, value)
    })
    return read(helper.expression, local, depth + 1)
  }

  function helper(node: ArrowFunctionExpression | FunctionDeclaration, env: Scope): Helper {
    const body = node.body
    const expression = body.type !== 'BlockStatement' ? body
      : body.body.length === 1 && body.body[0].type === 'ReturnStatement' && body.body[0].argument
    if (!expression || node.async || node.generator) throw new SourceError('Use one pattern expression in a helper.', node)
    return { params: node.params, expression, env }
  }

  // Shared subpatterns can be queried many times by one selector or control.
  // Limit intermediate work as well as final onsets, even for nested patterns.
  let work = 2_000_000
  function read(node: Argument, env: Scope, depth = 0): Value {
    const value = expression(node, env, depth)
    if (node.type !== 'CallExpression' || typeof value !== 'object' || !('pattern' in value)) return value
    const inner = value.pattern
    const pattern = new Pattern(state => {
      if (--work < 0) throw new Error('Too many nested pattern queries.')
      const haps = inner.query(state)
      work -= haps.length
      if (haps.length > limits.events * 2 || work < 0) throw new Error('Too many intermediate events.')
      return haps
    })
    return { pattern, cost: value.cost }
  }

  function expression(node: Argument, env: Scope, depth: number): Value {
    if (--budget < 0 || depth > 64) throw new SourceError('Simplify the expression or reduce its nesting.', node)
    const next = (arg: Argument) => read(arg, env, depth + 1)
    switch (node.type) {
      case 'Literal':
        if (typeof node.value === 'string' || typeof node.value === 'number') return node.value
        break
      case 'TemplateLiteral':
        if (!node.expressions.length) return node.quasis[0].value.cooked ?? ''
        break
      case 'Identifier': {
        const found = env.get(node.name)
        if (found !== undefined) return found
        throw new SourceError(`Unknown pattern or value “${node.name}”.`, node)
      }
      case 'UnaryExpression':
        if (node.operator === '-') return -number(next(node.argument))
        if (node.operator === '+') return number(next(node.argument))
        break
      case 'BinaryExpression': {
        if (node.left.type === 'PrivateIdentifier') break
        const left = next(node.left)
        const b = number(next(node.right))
        if (node.operator === '+' && typeof left === 'object' && 'pattern' in left) {
          return { ...left, pattern: left.pattern.add(pure(b)) }
        }
        const a = number(left)
        if (node.operator === '+') return number(a + b)
        if (node.operator === '-') return number(a - b)
        if (node.operator === '*') return number(a * b)
        if (node.operator === '/') return number(a / b)
        break
      }
      case 'ArrowFunctionExpression': return helper(node, env)
      case 'MemberExpression': {
        if (!node.computed || node.optional || node.object.type === 'Super' || node.property.type !== 'Literal') break
        const base = next(node.object)
        const i = node.property.value
        if (Array.isArray(base) && typeof i === 'number' && Number.isInteger(i) && i >= 0 && i < base.length) return base[i]
        if (base instanceof Map && typeof i === 'string' && base.has(i)) return base.get(i)!
        break
      }
      case 'ObjectExpression': {
        const entries = new Map<string, Value>()
        for (const prop of node.properties) {
          if (prop.type !== 'Property' || prop.method || prop.computed || prop.kind !== 'init' ||
            (prop.key.type !== 'Identifier' && prop.key.type !== 'Literal')) throw new SourceError('Use fixed section names.', prop)
          entries.set(prop.key.type === 'Identifier' ? prop.key.name : String(prop.key.value), next(prop.value as Expression))
        }
        return entries
      }
      case 'ArrayExpression':
        return node.elements.map(item => {
          if (!item) throw new SourceError('Fill in the missing section value.', node)
          return next(item)
        })
      case 'CallExpression': {
        const { callee, arguments: args } = node
        if (node.optional || args.some(arg => arg.type === 'SpreadElement')) break
        let base: Music | undefined
        let key: string
        if (callee.type === 'Identifier') key = callee.name
        else if (callee.type === 'MemberExpression' && !callee.computed && !callee.optional &&
          callee.property.type === 'Identifier' && callee.object.type !== 'Super') {
          key = callee.property.name
          // A common reversal spans many cycles. Account for the net rate
          // instead of charging a temporary fast() over a whole cycle.
          const rev = method(callee.object, 'rev', 0)
          const fast = rev && method(rev.target, 'fast', 1)
          if (key === 'slow' && args.length === 1 && fast) {
            const by = number(next(fast.args[0]))
            if (by > 0 && by <= 1024 && by === next(args[0])) {
              const input = music(next(fast.target))
              return { ...input, pattern: input.pattern.fast(by).rev().slow(by) }
            }
          }
          if (key === 'withHap') {
            const selection = stackSelection(node, source)
            if (selection) {
              const entries = new Map(selection.choices.map((arg, i) => [String(i), music(next(arg))]))
              changes.add('Used the stack index to select a voice.')
              return pick(music(next(selection.index)), 'pick', entries, true)
            }
          }
          // A destructured tuple mapped to a stack and joined at its onset
          // can be evaluated column by column, without evaluating a JS mapper.
          const mapping = method(callee.object, 'fmap', 1)
          const fn = mapping?.args[0]
          if (key === 'outerJoin' && !args.length && mapping && fn?.type === 'ArrowFunctionExpression' &&
            fn.params[0]?.type === 'ArrayPattern' && fn.body.type === 'CallExpression') {
            const tuple = music(next(mapping.target))
            const local = new Map(env)
            fn.params[0].elements.forEach((id, i) => {
              if (id?.type !== 'Identifier') throw new SourceError('Name each field in the tuple.', fn)
              local.set(id.name, field(tuple, i, 0))
            })
            changes.add('Mapped tuple fields to separate lines.')
            return read(fn.body, local, depth + 1)
          }
          base = music(next(callee.object))
        } else break
        if (!base && key === 'add' && args.length === 2) {
          const [a, b] = args.map(arg => music(next(arg)))
          return { cost: bounded(a.cost + b.cost), pattern: a.pattern.add(b.pattern) }
        }
        if (!base && key === 'cps' && args.length === 1) {
          const tempo = music(next(args[0])).pattern.queryArc(0, 1, { propagateExceptions: true })[0]?.value
          bpm = Number(tempo) * 240
          changes.add('Used the initial tempo for the whole loop.')
          return { pattern: silence, cost: 1 }
        }
        if (base && (key === 'fmap' || key === 'withValue') && args.length === 1 && args[0].type === 'ArrowFunctionExpression') {
          const body = args[0].body
          if (body.type === 'Literal' && typeof body.value === 'number') return { ...base, pattern: base.pattern.fmap(() => body.value) }
          const get = body.type === 'ConditionalExpression' ? body.consequent : body
          if (get.type === 'MemberExpression' && get.computed && get.property.type === 'Literal' && typeof get.property.value === 'number') {
            return field(base, get.property.value, body.type === 'ConditionalExpression' && body.alternate.type === 'Literal'
              ? scalar(next(body.alternate)) : 0)
          }
        }
        if (base && key === 'echo' && args.length === 3) {
          const [times, interval, feedback] = args.map(arg => number(next(arg)))
          const cost = bounded(base.cost * factor(times))
          if (Math.abs(interval) > 16 || Math.abs(feedback) > 1) break
          return { cost, pattern: base.pattern.echo(times, interval, feedback) }
        }
        if (!base && key === 'register' && args.length === 2 && args[1].type === 'ArrowFunctionExpression') {
          const name = next(args[0])
          if (typeof name !== 'string') break
          // Known tuple and fretboard idioms have bounded local implementations.
          // Never pass a source callback to Strudel's register or to JS.
          const fn = adapters.has(name) ? { adapter: name } : helper(args[1], env)
          registered.set(name, fn)
          if ('adapter' in fn) changes.add('Used the built-in version of .' + name + '().')
          return fn
        }
        if (!base && env.has(key)) return apply(env.get(key), args.map(next), depth)
        if (base && registered.has(key)) {
          if (key === 'addeg' && args.length === 1) return addDegree(base, music(next(args[0])))
          if (key === 'at' && args.length === 1) return field(base, number(next(args[0])), 0)
          if (key === 'rem' && args.length === 1) return { ...base, pattern: base.pattern.mod(factor(number(next(args[0])))) }
          if (key === 'addmytempo' && input === 'keyboard') return base
          if (key === 'mykeys' && input) {
            changes.add('Converted the triggered notes with their gates open.')
            return { ...base, pattern: base.pattern.fmap(() => 1) }
          }
          if (key === 'markov' && args.length === 1) {
            const tables = env.get('markovtables')
            const table = tables instanceof Map && tables.get(String(scalar(next(args[0]))))
            if (!Array.isArray(table)) break
            return transitions(base, table.map(row => Array.isArray(row) ? row.map(v => number(v)) : []))
          }
          if (key === 'timeconv') {
            const units = env.get('conversions')
            if (!(units instanceof Map)) break
            return { ...base, pattern: base.pattern.fmap(value => {
              if (!Array.isArray(value)) throw new Error('Expected a duration and unit.')
              return number(value[0]) * number(units.get(String(value[1])))
            }) }
          }
          if (key === 'rebaser' && args.length === 1) {
            const interval = number(next(args[0]))
            return { ...base, pattern: base.pattern.fmap(value => {
              const [, degree, suffix] = /^(-?\d+)(i+)$/.exec(String(value)) ?? []
              return degree ? Number(degree) + interval * suffix.length : value
            }) }
          }
          if (key === 'split' && args.length === 2) {
            const defaults = next(args[0])
            if (!Array.isArray(defaults) || defaults.length > 32) break
            return apply(next(args[1]), [defaults.map((v, i) => field(base!, i, scalar(v)))], depth)
          }
          if (key === 'ati' && args.length === 2) return field(base, number(next(args[0])), scalar(next(args[1])))
          if (key === 'fvi' && args.length === 2) {
            const i = number(next(args[0]))
            const match = scalar(next(args[1]))
            return { ...base, pattern: base.pattern.filterValues(v => Array.isArray(v) && v[i] === match) }
          }
          if (key === 'toscale' && !args.length) return chordScale(base)
          if (key === 'gString' && args.length) {
            const tuning = args[1] ? next(args[1]) : env.get('standardtuning')
            if (!Array.isArray(tuning)) break
            return stringPart(base, number(next(args[0])), tuning.map(v => number(v)))
          }
          const fn = registered.get(key)!
          if ('expression' in fn) return apply(fn, [...args.map(next), base], depth)
          if (key !== 'as' && key !== 'pickRestart') throw new SourceError('Check the arguments to ' + key + '().', node)
        }
        if (base && (key === 'layer' || key === 'superimpose') && args.length) {
          const parts = args.map(arg => music(apply(next(arg), [base!], depth)))
          if (key === 'superimpose') parts.unshift(base)
          return together(parts)
        }
        if (base && key === 'pickF' && args.length === 2) {
          const index = music(next(args[0]))
          const choices = next(args[1])
          if (!Array.isArray(choices) || !choices.length) break
          const entries = new Map(choices.map((fn, i) => [String(i), music(apply(fn, [base!], depth))]))
          return pick(index, 'pick', entries, true)
        }
        if (base && key === 'apply' && args.length === 1) {
          const selection = args[0].type !== 'SpreadElement' && method(args[0], 'pickRestart', 1)
          if (selection) {
            const values = next(selection.args[0])
            if (!(values instanceof Map || Array.isArray(values))) break
            const entries = new Map<string, Music>()
            for (const [k, fn] of values.entries()) entries.set(String(k), music(apply(fn, [base], depth)))
            return pick(music(next(selection.target)), 'pickRestart', entries, Array.isArray(values))
          }
          return apply(next(args[0]), [base], depth)
        }
        if (base && ['pick', 'pickOut', 'pickRestart', 'pickmod'].includes(key) && args.length === 1) {
          const values = next(args[0])
          if (!(values instanceof Map || Array.isArray(values))) break
          if (key === 'pickRestart') sections = true
          const entries = new Map<string, Music>()
          for (const [k, value] of values.entries()) entries.set(String(k), music(value))
          return pick(base, key, entries, Array.isArray(values))
        }
        if (combiners.has(key) && args.length) {
          const parts = args.map(item => music(next(item)))
          if (base) parts.unshift(base)
          const cost = bounded(parts.reduce((sum, item) => sum + item.cost, 0))
          if (key === 'stack') return together(parts)
          const combine = key === 'cat' || key === 'slowcat' ? slowcat : fastcat
          return { pattern: combine(...parts.map(item => item.pattern)), cost }
        }
        if (!base && (key === 'arrange' || key === 'timeCat') && args.length) {
          let length = 0
          let cost = 0
          const sections = args.map((item): [number, Pattern] => {
            const pair = next(item)
            if (!Array.isArray(pair) || pair.length !== 2) throw new SourceError('Use [bars, pattern] in arrange().', item)
            const bars = number(pair[0])
            if (bars < 1 / 64 || bars > (key === 'arrange' ? 128 : 1024)) throw new SourceError('Check section length.', item)
            const part = music(pair[1])
            length += bars
            cost = bounded(cost + part.cost)
            return [bars, part.pattern]
          })
          if (key === 'timeCat') return { pattern: timeCat(...sections), cost }
          duration = Math.max(duration, Math.ceil(length))
          return { pattern: arrange(...sections), cost }
        }
        if (!base && key === 'slider' && args.length) {
          changes.add('Sliders use their initial values.')
          return number(next(args[0]))
        }
        if (!base && key === 'run' && args.length === 1) {
          const count = factor(number(next(args[0])))
          return { pattern: run(count), cost: count }
        }
        if (base && (key === 'range' || key === 'rangex') && args.length === 2) {
          const [from, to] = args.map(arg => number(next(arg)))
          return { ...base, pattern: base.pattern[key](from, to) }
        }
        if (!base && key === 'irand' && args.length === 1) return { pattern: irand(factor(number(next(args[0])))), cost: 1 }
        if (!base && key === 'reify' && args.length === 1) return music(next(args[0]))
        if (!base && key === 'pure' && args.length === 1) {
          const input = next(args[0])
          return typeof input === 'string' ? { pattern: pure(input), cost: 1 } : music(input)
        }
        if (base && key === 'floor' && !args.length) return { ...base, pattern: base.pattern.floor() }
        if (base && key === 'hush') return { pattern: silence, cost: 1 }
        if (base && key === 'piano' && !args.length) return { ...base, pattern: base.pattern.s('piano') }
        if (base && key === 'voicing' && !args.length) {
          const dictionary = voicings
          const voiced = base.pattern.fmap(v => {
            const value = typeof v === 'string' ? { chord: v } : v
            if (!value || typeof value !== 'object' || !('chord' in value)) throw new Error('Expected a chord symbol.')
            let chord = String(value.chord)
            if (registered.has('gString') && /^[A-G][#b]?m?[xs]$/.test(chord)) {
              chord = chord.slice(0, -1)
              changes.add('Used the base chords for alternate guitar fingerings.')
            }
            return { dictionary, ...value, chord }
          })
          return { ...base, pattern: voiced.voicing() }
        }
        if (base && key === 'as' && args.length === 1) {
          const names = next(args[0])
          const fields = typeof names === 'string' ? names.split(':') : names
          if (!Array.isArray(fields) || fields.some(f => typeof f !== 'string' || !isControlName(f))) break
          return { ...base, pattern: controls.as(pure(fields.map(scalar)), base.pattern) }
        }
        if (base && (key === 'rev' || key === 'palindrome') && !args.length) {
          return { ...base, pattern: base.pattern[key]() }
        }
        if (base && (key === 'euclid' || key === 'euclidRot') && (args.length === 2 || args.length === 3)) {
          const [pulses, steps, rotation = 0] = args.map(arg => number(next(arg)))
          if (factor(pulses) > factor(steps) || !Number.isSafeInteger(rotation)) break
          const cost = bounded(base.cost * steps)
          return { cost, pattern: rotation ? base.pattern.euclidRot(pulses, steps, rotation) : base.pattern.euclid(pulses, steps) }
        }
        if (base && args.length === 1) {
          if (key === 'slow' || key === 'fast' || key === 'ply' || key === 'segment' || key === 'seg') {
            const by = number(next(args[0]))
            if (key === 'slow' || key === 'fast') {
              if (by < 1 / 32 || by > (key === 'slow' ? 1024 : 128)) break
            } else factor(by)
            const cost = bounded(base.cost * Math.max(1, Math.ceil(key === 'slow' ? 1 / by : by)))
            return { cost, pattern: base.pattern[key === 'seg' ? 'segment' : key](by) }
          }
          if (key === 'early' || key === 'late') {
            const offset = next(args[0])
            if (typeof offset !== 'number') {
              const shift = music(offset)
              return { cost: bounded(base.cost + shift.cost), pattern: base.pattern[key](shift.pattern.fmap(n => {
                if (!Number.isFinite(n) || Math.abs(Number(n)) > 1024) throw new Error('Check the time shift.')
                return n
              })) }
            }
            if (Math.abs(offset) > 1024) break
            return { ...base, pattern: base.pattern[key](offset) }
          }
          if (key === 'cpm' || key === 'cps') {
            bpm = number(next(args[0])) * (key === 'cpm' ? 4 : 240)
            return base
          }
          if (key === 'rootNotes') return { ...base, pattern: base.pattern.rootNotes(music(next(args[0])).pattern) }
          if (key === 'degradeBy') return { ...base, pattern: base.pattern.degradeBy(number(next(args[0]))) }
          if (key === 'mask' || key === 'struct' || key === 'add' || key === 'sub' || key === 'mul' || key === 'div' ||
            key === 'scale' || key === 'transpose' || key === 'scaleTranspose' || key === 'arp' || key === 'restart') {
            const other = music(next(args[0]))
            const cost = bounded(base.cost + other.cost)
            return { cost, pattern: base.pattern[key](other.pattern) }
          }
        }
        if (base && key === 'dict' && args.length === 1) {
          const dict = next(args[0])
          if (dict instanceof Map) {
            if (dict.size > 64) break
            const dictionary: Record<string, string[]> = Object.create(null)
            for (const [symbol, shapes] of dict) {
              if (!Array.isArray(shapes) || shapes.length > 32 || !shapes.every(shape => typeof shape === 'string' &&
                /^-?\d{1,2}(?: -?\d{1,2}){0,11}$/.test(shape))) throw new SourceError('Check chord voicings.', args[0])
              dictionary[symbol] = shapes as string[]
            }
            return { ...base, pattern: base.pattern.fmap(v => typeof v === 'string' ? { chord: v, dictionary }
              : typeof v === 'object' ? { ...v, dictionary } : v) }
          }
        }
        if (base && key === 'env' && (args[0]?.type === 'ObjectExpression' ||
          args[0]?.type === 'Identifier' && env.get(args[0].name) instanceof Map)) {
          changes.add('Left out the custom .' + key + '() settings.')
          return base
        }
        if ((Object.hasOwn(ranges, key) || aliases.has(key)) && Object.hasOwn(controls, key)
          && (args.length === 1 || base && !args.length)) {
          const arg = args.length ? music(next(args[0])) : undefined
          const cost = bounded((base?.cost ?? 0) + (arg?.cost ?? 0))
          return { cost, pattern: controls[key](arg?.pattern, base?.pattern) }
        }
        if (base && (visual.has(key) || isControlName(key) || key === 'bank' || key === 'jux' || key === 'sometimes'
          || key === 'midi' || key === 'sometimesBy' || key === 'often' || key === 'rarely' || key === 'every' || key === 'when')) {
          changes.add(`Left out .${key}().`)
          return base
        }
        throw new SourceError(`Cannot convert ${key}() to Studio tracks.`, callee)
      }
    }
    throw new SourceError('Use direct Strudel calls and fixed values here.', node)
  }

  for (const statement of body) {
    if (statement.type === 'EmptyStatement') continue
    try {
      if (statement.type === 'VariableDeclaration') {
        for (const { id, init } of statement.declarations) {
          if (id.type !== 'Identifier' || !init) throw new SourceError('Give each pattern a name and a value.', id)
          scope.set(id.name, read(init, scope))
        }
        continue
      }
      if (statement.type === 'FunctionDeclaration' && statement.id) {
        scope.set(statement.id.name, helper(statement, scope))
        continue
      }
      const label = statement.type === 'LabeledStatement' ? statement.label.name : ''
      const line = statement.type === 'LabeledStatement' ? statement.body : statement
      if (line.type !== 'ExpressionStatement') throw new SourceError('Only pattern declarations and calls can be converted.', line)
      if (label.startsWith('_') || label.endsWith('_')) continue
      const expr = line.expression
      const device = inputHandler(expr)
      if (device) {
        input = device
        changes.add('Skipped live ' + device + ' input.')
        continue
      }
      if (expr.type === 'AssignmentExpression' && expr.operator === '=' && expr.left.type === 'MemberExpression' &&
        !expr.left.computed && expr.left.property.type === 'Identifier' && ['enumerate', 'warp'].includes(expr.left.property.name) &&
        expr.left.object.type === 'MemberExpression' && expr.left.object.object.type === 'Identifier' &&
        expr.left.object.object.name === 'Pattern' && expr.left.object.property.type === 'Identifier' &&
        expr.left.object.property.name === 'prototype' && expr.right.type === 'FunctionExpression') {
        changes.add('Skipped custom pattern extensions.')
        continue
      }
      if (method(expr, 'out', 0)) {
        changes.add('Left out the video output.')
        continue
      }
      const call = expr.type === 'AwaitExpression' ? expr.argument : expr
      if (call.type === 'CallExpression' && call.callee.type === 'Identifier') {
        const key = call.callee.name
        if (key === 'register') {
          read(call, scope)
          continue
        }
        if (key === 'setDefaultVoicings' && call.arguments.length === 1) {
          const name = read(call.arguments[0], scope)
          if (typeof name !== 'string' || !['ireal', 'legacy', 'ireal-ext', 'triads', 'guidetones', 'lefthand'].includes(name)) {
            throw new SourceError('Unknown voicing dictionary.', call)
          }
          voicings = name
          continue
        }
        if ((key === 'all' || key === 'each') && call.arguments.length === 1) {
          transforms.push(read(call.arguments[0], scope))
          continue
        }
        if (key === 'initHydra' || key === 'samples' || key === 'loadSamples' || key === 'setVoicingRange' || visual.has(key)) {
          changes.add(`Left out ${key}().`)
          continue
        }
        if (tempoCalls.has(key) && call.arguments.length === 1) {
          const unit = key.toLowerCase().slice(-3)
          bpm = number(read(call.arguments[0], scope)) * (unit === 'cps' ? 240 : unit === 'cpm' ? 4 : 1)
          continue
        }
      }
      // A repeated named label replaces its previous layer. Each $ label is
      // independent, and a solo label (S$) silences the other layers.
      const selected = label.length > 1 && label.startsWith('S')
      if (selected && !solo) {
        solo = true
        layers.length = 0
        named.clear()
      }
      if (solo && !selected) continue
      const layer = music(read(expr, scope))
      total = bounded(total + layer.cost)
      const name = label.replace(/^S?\$+/, '') || (expr.type === 'Identifier' ? expr.name : '')
      const index = named.get(label) ?? layers.length
      if (label && !label.includes('$')) named.set(label, index)
      layers[index] = { ...layer, name, span: expr }
    } catch (error) {
      if (error instanceof SourceError) throw error
      throw new SourceError(error instanceof Error ? error.message : 'Check this Strudel expression.', statement)
    }
  }
  const sectionLoop = sections && !duration
  if (sectionLoop) {
    duration = maxBars
    changes.add('Imported a loop of the first ' + maxBars + ' bars of the section pattern.')
  }
  for (const transform of transforms) {
    for (const layer of layers) Object.assign(layer, music(apply(transform, [layer], 0)))
  }
  if (!(bpm >= tempoRange[0] / 32 && bpm <= tempoRange[1] * 16)) throw new Error('Check the tempo.')
  // One Strudel cycle can represent fewer than four beats. Keep seconds
  // between onsets even when the displayed BPM must change to fit Studio.
  if (bpm < tempoRange[0] || bpm > tempoRange[1]) {
    let by = 1
    while (bpm / by < tempoRange[0]) by /= 2
    while (bpm / by > tempoRange[1]) by *= 2
    for (const layer of layers) layer.pattern = layer.pattern.fast(by)
    if (!sectionLoop) duration = Math.ceil(duration / by)
    bpm /= by
    changes.add(`Counted ${by} Strudel cycles per bar to keep the playback speed.`)
  }
  if (duration > maxBars) changes.add(`Kept the first ${maxBars} bars of the arrangement.`)
  return { layers, changes, bpm, bars: Math.min(duration || defaultBars, maxBars) }
}
