// The v2 contract accepts only a flat, complete list of literal rows. No expression evaluation.
export function validViewProgram(program: string) {
  if (program.length > 8192 || /[<>]|(?:[a-z][\w+.-]*:|\/\/)\/|\b(?:javascript|data|mailto):/i.test(program)) {return false}
  const lines = program.split('\n')
  if (lines.length > 49 || lines.some(line => line.length > 512 || /\p{Cc}|\p{Cf}/u.test(line))) {return false}
  const root = /^root *= *Col\(\[([\w, ]+)\]\)$/.exec(lines[0])
  if (!root) {return false}
  const order = root[1].split(',').map(name => name.trim())
  if (order.length > 24 || new Set(order).size !== order.length || order.includes('root')) {return false}
  const fields = new Set<string>()
  let row = 0
  for (const line of lines.slice(1)) {
    const assignment = /^(\$?[a-z]\w{0,31}) *= *(.+)$/.exec(line)
    if (!assignment) {return false}
    const [, id, value] = assignment
    if (id.startsWith('$')) {
      const initial = /^"([^"\\]{1,160})"$/.exec(value)
      if (row || fields.has(id) || !initial?.[1].trim()) {return false}
      fields.add(id)
      continue
    }
    if (id !== order[row++]) {return false}
    const literal = /^(?:Title|Text)\("([^"\\]{1,160})"\)$/.exec(value)
    if (literal?.[1].trim()) {continue}
    const input = /^Input\((\$[a-z]\w{0,31}), *"([^"\\]{1,160})", *"text"\)$/.exec(value)
    if (!input?.[2].trim() || !fields.delete(input[1])) {return false}
  }
  return row === order.length && fields.size === 0
}
