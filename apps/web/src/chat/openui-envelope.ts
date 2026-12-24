const fence = '\n\n```openui-live\n'
const maxProgram = 8192

/** Only an exact trailing fence is a live answer. Never use Markdown's synthetic close. */
export function openUIEnvelope(text: string, streaming: boolean) {
  if (!text.slice(0, 4096).includes('```openui-live')) {return null}
  const limit = 2 * (maxProgram + 2048 + fence.length + 4)
  const normalized = text.slice(0, limit).replaceAll(/\r\n?/g, '\n')
  const at = normalized.indexOf(fence)
  if (at <= 0) {return null}
  const answer = normalized.slice(0, at).trim()
  if (!answer || /```|~~~/.test(answer)) {return null}
  const body = normalized.slice(at + fence.length)
  const closed = body.trimEnd().endsWith('\n```')
  const source = closed ? body.trimEnd().slice(0, -4) : body
  const overflow = text.length > limit || source.length > maxProgram || answer.length > 2048
  const fallback = overflow ? `${source.slice(0, maxProgram)}…` : source
  const eligible = !overflow && !source.includes('```') && (closed || streaming)
  return {
    answer: answer.slice(0, 2048),
    fallback,
    program: eligible ? closed ? source : source.slice(0, source.lastIndexOf('\n') + 1) : null,
  }
}
