import type { ExtensionContext } from '@earendil-works/pi-coding-agent'

/** Read original user turns, not the provider context (which can include a project background in the user role). */
export function toolLanguage(ctx: ExtensionContext, explicit?: 'zh' | 'en') {
  if (explicit) {return explicit}
  const branch = ctx.sessionManager.getBranch()
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i]
    if (entry.type !== 'message' || entry.message.role !== 'user') {continue}
    const { content } = entry.message
    const text = typeof content === 'string' ? content : content.filter(part => part.type === 'text').map(part => part.text).join('\n')
    const request = text.replaceAll(/^(?:\[Attached file .*\]|>.*)$|```[^]*?```|`[^`\n]*`/gm, '')
    const prose = request.replaceAll(/"[^"\n]*"|“[^“”\n]*”/g, '')
    if (/\p{Script=Han}/u.test(prose)) {return 'zh'}
    if (/[a-z]/i.test(prose)) {return 'en'}
    if (/\p{Script=Han}/u.test(request)) {return 'zh'}
    // A time, number or emoji alone can answer a question from the preceding turn.
  }
  return 'en'
}
