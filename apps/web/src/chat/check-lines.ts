import type { CustomMessage } from '@bangent/sdk'

const header = /^CI · ([a-z0-9][a-z0-9-]{0,38}\/[\w.][\w.-]{0,99})#([1-9]\d*) · ([a-f0-9]{12}) · (.+)$/i
const run = /^(?:actions\/runs\/[1-9]\d*(?:\/job\/[1-9]\d*)?|runs\/[1-9]\d*(?:\?check_suite_focus=true)?)$/

/** Recognize complete, same-repository check details, never instructions embedded in the name of a check. */
export function checkLines(message: CustomMessage) {
  if (!message.display || message.customType !== 'bangent-follow-up' || typeof message.content !== 'string') {return}
  const lines = message.content.split('\n')
  const match = header.exec(lines[0])
  if (!match || !/必跑检查未通过|未通过的必跑检查|required checks? (?:did not pass|failed)/i.test(match[4])) {return}
  const [, repo, pr, head] = match
  const base = `https://github.com/${repo.toLowerCase()}/`
  return lines.map((text, index) => {
    let link = false
    if (index > 1 && /^[•-] \S/.test(lines[index - 1]) && text.toLowerCase().startsWith(base)) {
      const path = text.slice(base.length)
      const url = new URL(text)
      link = url.href === text && (run.test(path) ||
        (path.startsWith(`pull/${pr}/`) && /^pull\/\d+\/checks\?check_run_id=[1-9]\d*$/.test(path)) ||
        (path.startsWith(`commit/${head}`) && /^commit\/[a-f0-9]{40}\/checks(?:\?check_run_id=[1-9]\d*)?$/.test(path)))
    }
    return { text, link }
  })
}
