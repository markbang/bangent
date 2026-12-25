import { evaluate, parseExpression, tokenize } from '@openuidev/lang-core'
import type { ASTNode } from '@openuidev/lang-core'

export const numberLimit = 1_000_000_000

type Row =
  | { kind: 'Title'; label: string }
  | { kind: 'Text'; value: ASTNode }
  | { kind: 'Input'; label: string; name: string; initial: number }
  | { kind: 'TextInput'; label: string; name: string; initial: string }
  | { kind: 'Checkbox'; label: string; name: string; initial: boolean; lineThrough: boolean }

function requireValid<T>(valid: T): asserts valid {
  if (!valid) {throw new Error('Unsupported OpenUI program')}
}

// The upstream parser recovers partial strings, missing punctuation and trailing tokens.
// Only hand it a bounded, complete expression. Never resolve a graph of model references.
function expression(source: string) {
  const lexeme = /[ \t]*("(?:[^"\\]|\\["\\])*"|(?:Col|Text|Title|Input|Checkbox|@Round)\(|\$?[a-z]\w{0,31}|\d+(?:\.\d+)?|[()[\],+*/-])/gy
  const stack: Array<string> = []
  let operand = true
  let count = 0
  while (lexeme.lastIndex < source.length) {
    const token = lexeme.exec(source)?.[1]
    requireValid(token && ++count <= 80)
    if (operand) {
      if (token.endsWith('(') || token === '[') {
        requireValid(stack.length < 12)
        stack.push(token)
      } else {
        requireValid(!')],+*/-'.includes(token))
        operand = false
      }
    } else if (token === ')' || token === ']') {
      const open = stack.pop()
      requireValid(open && (open === '[') === (token === ']'))
    } else {
      requireValid('+-*/'.includes(token) || (token === ',' && stack.length && stack.at(-1) !== '('))
      operand = true
    }
  }
  requireValid(!operand && !stack.length)
  return parseExpression(tokenize(source))
}

function label(node: ASTNode) {
  requireValid(node?.k === 'Str' && node.v.trim() && node.v.length <= 160)
  return node.v
}

type Defaults = Map<string, number | boolean | string>

function valueType(node: ASTNode, defaults: Defaults, depth = 0): 'text' | 'number' {
  requireValid(depth <= 12)
  switch (node.k) {
    case 'Str': return 'text'
    case 'Num':
      requireValid(node.v <= numberLimit)
      return 'number'
    case 'StateRef':
      requireValid(typeof defaults.get(node.n) === 'number')
      return 'number'
    case 'BinOp': {
      const left = valueType(node.left, defaults, depth + 1)
      const right = valueType(node.right, defaults, depth + 1)
      if (node.op === '+' && (left === 'text' || right === 'text')) {return 'text'}
      requireValid(['+', '-', '*', '/'].includes(node.op) && left === 'number' && right === 'number')
      return 'number'
    }
    case 'Comp': {
      const [arg, digits] = node.args
      requireValid(node.name === 'Round' && (node.args.length === 1 ||
        (node.args.length === 2 && digits.k === 'Num' && Number.isInteger(digits.v) && digits.v <= 4)))
      requireValid(valueType(arg, defaults, depth + 1) === 'number')
      return 'number'
    }
    default: throw new Error('Unsupported expression')
  }
}

function row(node: ASTNode, defaults: Defaults, version: 1 | 2): Row {
  requireValid(node.k === 'Comp')
  const [first, second, type] = node.args
  if (node.name === 'Title') {
    requireValid(node.args.length === 1 || (node.args.length === 2 && second.k === 'Str' && /^(?:sm|md|lg|xl|2xl|3xl)$/.test(second.v)))
    return { kind: 'Title', label: label(first) }
  }
  if (node.name === 'Text' && node.args.length === 1) {
    if (version === 2) {label(first)}
    else {valueType(first, defaults)}
    return { kind: 'Text', value: first }
  }
  requireValid(first?.k === 'StateRef')
  const initial = defaults.get(first.n)
  if (version === 2) {
    requireValid(node.name === 'Input' && node.args.length === 3 && type.k === 'Str' && type.v === 'text' && typeof initial === 'string')
    return { kind: 'TextInput', label: label(second), name: first.n, initial }
  }
  if (node.name === 'Input' && node.args.length === 3 && type.k === 'Str' && type.v === 'number' && typeof initial === 'number') {
    return { kind: 'Input', label: label(second), name: first.n, initial }
  }
  requireValid(node.name === 'Checkbox' && typeof initial === 'boolean' &&
    (node.args.length === 2 || (node.args.length === 3 && type.k === 'Bool')))
  return { kind: 'Checkbox', label: label(second), name: first.n, initial, lineThrough: type?.k === 'Bool' && type.v }
}

export function openUIRows(source: string, partial: boolean, version: 1 | 2 = 1) {
  try {
    requireValid(source.length <= 8192)
    if (version === 2) {requireValid(!partial && !/\\|:\/\/|[\p{Cf}\u2028\u2029]/u.test(source))}
    const lines = source.split('\n').filter(line => line.trim())
    requireValid(lines.length <= 49)
    const defaults: Defaults = new Map()
    const rows = new Map<string, Row>()
    const order = new Set<string>()
    for (const line of lines) {
      requireValid(line.length <= 512)
      const match = /^(\$?[a-z]\w{0,31})\s*=\s*(.+)$/.exec(line.trim())
      requireValid(match)
      const [, id, source] = match
      const node = expression(source)
      if (id === 'root') {
        requireValid(!order.size && node.k === 'Comp' && node.name === 'Col' && node.args.length === 1 && node.args[0].k === 'Arr')
        for (const child of node.args[0].els) {
          requireValid(child.k === 'Ref' && child.n !== 'root' && !order.has(child.n))
          order.add(child.n)
        }
        requireValid(order.size > 0 && order.size <= 24)
      } else if (id.startsWith('$')) {
        requireValid(!defaults.has(id) && defaults.size < 24)
        if (version === 2) {
          defaults.set(id, label(node))
        } else {
          requireValid(node.k === 'Bool' || (node.k === 'Num' && node.v <= numberLimit))
          defaults.set(id, node.v)
        }
      } else {
        requireValid(order.has(id) && !rows.has(id))
        rows.set(id, row(node, defaults, version))
      }
    }
    if (!partial) {
      const fields = new Set([...rows.values()].flatMap(item => 'name' in item ? [item.name] : []))
      requireValid(order.size && fields.size === defaults.size && rows.size === order.size)
      if (version === 2) {
        const labels = [...rows.values()].flatMap(item => item.kind === 'TextInput' ? [item.label.trim()] : [])
        requireValid(fields.size && labels.length === fields.size && new Set(labels).size === labels.length)
      }
    }
    return [...order].flatMap(id => {
      const item = rows.get(id)
      return item ? [{ id, ...item }] : []
    })
  } catch {
    return null
  }
}

export function displayValue(node: ASTNode, numbers: ReadonlyMap<string, number | null>) {
  const context = { getState: (name: string) => numbers.get(name), resolveRef: () => undefined }
  // Check intermediate numbers before concatenation can hide an overflow in a string.
  function valid(value: ASTNode): boolean {
    if (value.k === 'Comp' && !valid(value.args[0])) {return false}
    if (value.k === 'BinOp' && (!valid(value.left) || !valid(value.right))) {return false}
    const result = evaluate(value, context)
    return result === null || typeof result === 'string' || Number.isFinite(result)
  }
  return valid(node) ? String(evaluate(node, context)) : '—'
}
