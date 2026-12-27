import type { CallExpression, Expression } from 'acorn'

// Recognize a few compositions before walking their inner calls. Match only
// direct member calls, never evaluate a getter, method body or event listener.
export function method(expr: Expression, key: string, count: number) {
  if (expr.type !== 'CallExpression' || expr.optional || expr.arguments.length !== count) return
  const callee = expr.callee
  if (callee.type !== 'MemberExpression' || callee.computed || callee.optional ||
    callee.property.type !== 'Identifier' || callee.property.name !== key || callee.object.type === 'Super') return
  return { target: callee.object, args: expr.arguments }
}

export function stackSelection(expr: CallExpression, source: string) {
  const end = method(expr, 'withHap', 1)
  const filter = end && method(end.target, 'filterValues', 1)
  const eq = filter && method(filter.target, 'eq', 1)
  const start = eq && method(eq.target, 'withHap', 1)
  if (!start || !eq || !filter || !end) return
  const voices = start.target
  if (voices.type !== 'CallExpression' || voices.callee.type !== 'Identifier' || voices.callee.name !== 'stack') return
  const predicate = filter.args[0]
  if (predicate.type !== 'ArrowFunctionExpression' || predicate.params[0]?.type !== 'Identifier' ||
    predicate.body.type !== 'Identifier' || predicate.body.name !== predicate.params[0].name) return
  const [save, restore] = [start.args[0], end.args[0]]
  if (save.type === 'ArrowFunctionExpression' && restore.type === 'ArrowFunctionExpression' &&
    /\.context\.stacking\s*\[0\]/.test(source.slice(save.start, save.end)) &&
    /\.value\s*=\s*\w+\.context\./.test(source.slice(restore.start, restore.end))) {
    return { index: eq.args[0], choices: voices.arguments }
  }
}

export function inputHandler(expr: Expression) {
  if (expr.type === 'AssignmentExpression' && expr.operator === '=' && expr.left.type === 'MemberExpression' &&
    !expr.left.computed && expr.left.object.type === 'Identifier' && expr.left.object.name === 'window' &&
    expr.left.property.type === 'Identifier' && expr.left.property.name === 'onkeydown' &&
    expr.right.type === 'ArrowFunctionExpression') return 'keyboard'
  const listen = method(expr, 'addEventListener', 2)
  if (listen?.target.type === 'Identifier' && listen.target.name === 'window' && listen.args[0].type === 'Literal' &&
    listen.args[0].value === 'keydown' && listen.args[1].type === 'ArrowFunctionExpression') return 'keyboard'
  const then = method(expr, 'then', 1)
  const request = then && method(then.target, 'requestMIDIAccess', 0)
  if (request?.target.type === 'Identifier' && request.target.name === 'navigator' &&
    then?.args[0].type === 'ArrowFunctionExpression') return 'MIDI'
}
