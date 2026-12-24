import { interactiveAnswer } from '@bangent/sdk'

const fence = '\n\n```openui-live\n'
const maxProgram = 8192

/** The answer is always plain text. Only an exact final fence can replace it. */
export function openUIEnvelope(text: string, streaming: boolean) {
  const answer = interactiveAnswer(text)
  if (answer === undefined) {return null}
  const fallback = { answer, program: null }
  if (!answer || answer.length > 2048 || text.length > 2 * (maxProgram + 2048 + fence.length + 4) || /```|~~~/.test(answer)) {return fallback}
  const tail = text.slice(answer.length).replaceAll(/\r\n?/g, '\n')
  if (!tail.startsWith(fence)) {return fallback}
  const body = tail.slice(fence.length)
  const closed = body.trimEnd().endsWith('\n```')
  const source = closed ? body.trimEnd().slice(0, -4) : body
  if (source.length > maxProgram || source.includes('```') || (!closed && !streaming)) {return fallback}
  return { answer, program: closed ? source : source.slice(0, source.lastIndexOf('\n') + 1) }
}
