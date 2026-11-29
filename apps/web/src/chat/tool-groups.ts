import { getToolOrDynamicToolName, isToolUIPart, type DynamicToolUIPart, type ToolUIPart, type UIMessage } from 'ai'

export type ToolPart = DynamicToolUIPart | ToolUIPart
export type ToolTiming = { startedAt: number; endedAt?: number }
export type ToolTimings = ReadonlyMap<string, ToolTiming>

export type ToolGroupBlock = {
  kind: 'tool-group'
  id: string
  steps: readonly ToolPart[]
}

export type ConversationBlock =
  | { kind: 'user'; id: string; text: string; files: readonly string[] }
  | { kind: 'assistant-text'; id: string; text: string }
  | ToolGroupBlock

export function groupConversation(messages: readonly UIMessage[]): ConversationBlock[] {
  const blocks: ConversationBlock[] = []
  let open: ToolPart[] = []
  const flush = () => {
    const first = open[0]
    if (first) blocks.push({ kind: 'tool-group', id: `tools-${first.toolCallId}`, steps: open })
    open = []
  }

  for (const message of messages) {
    if (message.role === 'user') {
      flush()
      const text = message.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n')
      const files = message.parts.flatMap((part) => (part.type === 'file' ? [part.filename ?? part.mediaType] : []))
      blocks.push({ kind: 'user', id: message.id, text, files })
      continue
    }
    if (message.role !== 'assistant') continue
    message.parts.forEach((part, index) => {
      if (part.type === 'text') {
        flush()
        if (part.text) blocks.push({ kind: 'assistant-text', id: `${message.id}:${index}`, text: part.text })
      } else if (isToolUIPart(part)) {
        open.push(part)
      }
    })
  }
  flush()
  return blocks
}

export function isToolRunning(part: ToolPart): boolean {
  return (
    part.state === 'input-streaming' ||
    part.state === 'input-available' ||
    (part.state === 'output-available' && part.preliminary === true)
  )
}

export function hasToolResult(part: ToolPart): boolean {
  return part.state === 'output-error' || (part.state === 'output-available' && part.preliminary !== true)
}

export type ToolGroupStats = {
  count: number
  running: boolean
  failed: boolean
  failures: number
  durationMs?: number
  currentStep?: ToolPart
}

export function toolGroupStats(steps: readonly ToolPart[], timings: ToolTimings, now: number): ToolGroupStats {
  const runningSteps = steps.filter(isToolRunning)
  const running = runningSteps.length > 0
  const failures = running ? 0 : steps.filter((step) => step.state === 'output-error').length

  let startedAt: number | undefined
  let endedAt: number | undefined
  for (const step of steps) {
    const timing = timings.get(step.toolCallId)
    if (!timing) continue
    startedAt = startedAt === undefined ? timing.startedAt : Math.min(startedAt, timing.startedAt)
    if (timing.endedAt !== undefined) endedAt = endedAt === undefined ? timing.endedAt : Math.max(endedAt, timing.endedAt)
  }
  const end = running ? now : endedAt
  const durationMs = startedAt !== undefined && end !== undefined ? Math.max(0, end - startedAt) : undefined

  return {
    count: steps.length,
    running,
    failed: failures > 0,
    failures,
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(running ? { currentStep: runningSteps[runningSteps.length - 1] } : {}),
  }
}

export function stepDurationMs(part: ToolPart, timings: ToolTimings, now: number): number | undefined {
  const timing = timings.get(part.toolCallId)
  if (!timing) return undefined
  const end = timing.endedAt ?? (isToolRunning(part) ? now : undefined)
  return end === undefined ? undefined : Math.max(0, end - timing.startedAt)
}

export function formatDuration(ms: number | undefined): string {
  if (ms === undefined) return ''
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

const calls = (count: number) => `${count} tool ${count === 1 ? 'call' : 'calls'}`

export function formatToolSummary({
  count,
  durationMs,
  currentStep,
}: Pick<ToolGroupStats, 'count' | 'durationMs' | 'currentStep'>): string {
  const parts = [calls(count)]
  if (durationMs !== undefined) parts.push(formatDuration(durationMs))
  if (currentStep) parts.push(toolAction(currentStep))
  return parts.join(' · ')
}

/** Screen-reader copy for a status change; empty while nothing has been observed. */
export function formatToolAnnouncement(stats: ToolGroupStats): string {
  if (stats.running) return stats.currentStep ? `Running ${stepText(stats.currentStep)}` : 'Running'
  const duration = stats.durationMs !== undefined ? ` in ${formatDuration(stats.durationMs)}` : ''
  const failures = stats.failures > 0 ? ` with ${stats.failures} ${stats.failures === 1 ? 'failure' : 'failures'}` : ''
  return `${calls(stats.count)} finished${duration}${failures}`
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {}

const asString = (value: unknown) => (typeof value === 'string' && value ? value : undefined)
const asCount = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)

export function toolAction(part: ToolPart): string {
  return getToolOrDynamicToolName(part)
}

/** The file a step touched, else the command it ran. */
export function toolTarget(part: ToolPart): string | undefined {
  const input = asRecord(part.input)
  return asString(input.path) ?? asString(input.command)
}

export function stepText(part: ToolPart): string {
  const target = toolTarget(part)
  return target ? `${toolAction(part)} ${target}` : toolAction(part)
}

export function toolLineCounts(part: ToolPart): { additions?: number; deletions?: number } {
  const input = asRecord(part.input)
  const additions = asCount(input.additions)
  const deletions = asCount(input.deletions)
  return { ...(additions !== undefined ? { additions } : {}), ...(deletions !== undefined ? { deletions } : {}) }
}

export function toolDiff(part: ToolPart): string | undefined {
  return part.state === 'output-available' ? asString(asRecord(part.output).diff) : undefined
}

export function toolOutputText(output: unknown): string {
  if (typeof output === 'string') return output
  const content = asRecord(output).content
  if (Array.isArray(content)) {
    const text = content
      .flatMap((block) => {
        const record = asRecord(block)
        return record.type === 'text' && typeof record.text === 'string' ? [record.text] : []
      })
      .join('\n')
    if (text) return text
  }
  return output === undefined ? '' : JSON.stringify(output, null, 2)
}
