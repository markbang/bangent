// Only project metadata and previews use these projections. Never rewrite transcript messages or source paths.
function unwrap(text: string) {
  return text.replaceAll(/\[\[\s*(project_default|follow_up|decision)\s*:\s*([^\r\n]*?)(?:\]\]|$)/gim, (_, kind: string, body: string) => {
    if (kind.toLowerCase() === 'decision') {return body.trim()}
    try {
      const value: unknown = JSON.parse(body)
      if (value && typeof value === 'object' && 'text' in value && typeof value.text === 'string') {return value.text}
    } catch {return ''}
    return ''
  })
}

type MemoryGroup = 'memory.profile' | 'memory.habits' | 'memory.tips' | 'memory.summary' | 'memory.older'

const headings = new Map<string, MemoryGroup>([
  ['user profile', 'memory.profile'], ['user preferences', 'memory.habits'], ['general tips', 'memory.tips'],
  ["what's in memory", 'memory.summary'], ['older memory topics', 'memory.older'],
])
const section = /(?:`?v1`?\s+)?#{2,4}\s+(User Profile|User preferences|General Tips|What['’]s in Memory|Older Memory Topics)\b/gi
const decision = /^\s*(?:[-*+]\s+)?(?:\*\*)?Decision(?:\*\*)?\s*[:：](?:\*\*)?\s*/i

function stripMetadata(line: string) {
  return line.replace(/^(?:[-*+]\s+)?`?rollout_summaries\/[^\s`]+`?\s*[—–-]?\s*/i, '')
    .replace(/\s*;?\s*`?thread_id\s*[=:]\s*[\w-]+`?\s*$/i, '')
    .replace(decision, '').trim()
}

export function readablePrompt(text: string) {
  if (!/\[\[|##|Decision\s*(?:\*\*)?[:：]|rollout_summaries\/|thread_id|^`?v1`?$/im.test(text)) {return text.trim()}
  return unwrap(text).replaceAll(section, '').split(/\r?\n/)
    .map(line => /^`?v1`?$/i.test(line.trim()) ? '' : stripMetadata(line.trim())).filter(Boolean).join('\n')
}

export function memoryGroups(text: string) {
  const groups = new Map<MemoryGroup, Array<string>>()
  let group: MemoryGroup = 'memory.summary'
  // Titles and clipped excerpts can flatten the memory engine's Markdown into a single line.
  const lines = unwrap(text).replaceAll(section, '\n## $1\n').split(/\r?\n/)
  for (const raw of lines) {
    const line = raw.trim().replace(/^#{1,6}\s+/, '')
    if (!line || /^`?v1`?$/i.test(line)) {continue}
    const heading = headings.get(line.toLowerCase().replace('’', "'"))
    if (heading && raw.trimStart().startsWith('#')) {group = heading; continue}
    const item = stripMetadata(line.replace(/^[-*+]\s+/, ''))
    if (!item || (group !== 'memory.summary' && /^(?:not established|unestablished|none|尚未确定|未确定|暂无)[.。]?$/i.test(item))) {continue}
    const rows = groups.get(group) ?? []
    rows.push(item)
    groups.set(group, rows)
  }
  return groups
}

export function memoryFact(text: string) {
  return [...memoryGroups(text).values()].flat().join('\n')
}
