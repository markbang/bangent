import { expiredProjectDefault, inlineEditLimit, messageSpan, replyRuns, wantsInteractiveReply } from '@bangent/sdk'
import type { AgentMessage, AssistantMessage, CustomMessage, FoldedTrace, ImageContent, SessionView, TextContent, ToolCall, ToolResult, ToolResultMessage } from '@bangent/sdk'
import { translator } from '../i18n/translate'
import { openUIEnvelope } from './openui-envelope'
import { readablePrompt } from './memory-text'
import { checkLines } from './check-lines'
import type { Translate } from '../i18n/translate'

export type StepStatus = 'streaming' | 'running' | 'done' | 'failed'

/** One tool call and what became of it. */
export type ToolStep = {
  id: string
  name: string
  args: ToolCall['arguments']
  status: StepStatus
  output?: ToolResult
  outputDeferred?: true
  durationMs?: number
}

export type ThinkingStep = {
  id: string
  text: string
  streaming: boolean
}

export type MessageStep = {
  id: string
  text: string
}

export type TraceItem =
  | { kind: 'thinking'; step: ThinkingStep }
  | { kind: 'message'; step: MessageStep }
  | { kind: 'tool'; step: ToolStep }

export type TurnMetrics = {
  durationMs?: number
  tokens?: number
  cost?: number
}

export type Block =
  | { kind: 'user'; id: string; text: string; images: Array<ImageContent> }
  | { kind: 'text'; id: string; text: string; streaming: boolean; program?: string | null; viewProgram?: string; answerId?: string; originalReplyId?: string }
  | { kind: 'trace'; id: string; items: Array<TraceItem>; notice?: string; folded?: FoldedTrace }
  | { kind: 'bash'; id: string; command: string; output: string; exitCode?: number; running: boolean; cancelled: boolean }
  | { kind: 'summary'; id: string; title: string; text: string }
  | { kind: 'note'; id: string; text: string; tone: 'muted' | 'error'; checks?: ReturnType<typeof checkLines>; digest?: Array<string> }
  | { kind: 'metrics'; id: string; metrics: TurnMetrics }

export const textOf = (content: string | Array<TextContent | ImageContent>): string =>
  typeof content === 'string' ? content : content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')

const imagesOf = (content: string | Array<TextContent | ImageContent>): Array<ImageContent> => (typeof content === 'string' ? [] : content.filter((block): block is ImageContent => block.type === 'image'))

export { replyRuns }

const uuid = (id: unknown): id is string => typeof id === 'string' && /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(id)

// Only Pi's structured follow-up metadata can supply a destination. Never parse links from copied text.
function digestSources({ customType, content, details }: CustomMessage) {
  if (customType !== 'bangent-follow-up' || typeof content !== 'string' || !details || typeof details !== 'object' ||
      !('delivery' in details) || !uuid(details.delivery) || !('digest' in details) || !Array.isArray(details.digest)) {return}
  const ids: Array<unknown> = details.digest
  if (!ids.length || ids.length > 3 || !ids.every(uuid) || new Set(ids).size !== ids.length) {return}
  const [header, ...lines] = content.split('\n')
  if (header !== '项目日报' && header !== 'Project digest') {return}
  if (lines.length !== ids.length * 2 || lines.some(line => !line.trim() || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(line))) {return}
  return ids
}

const isArgsObject = (value: unknown): value is ToolCall['arguments'] => value !== null && typeof value === 'object'

function parsedArgs(raw: string | undefined): ToolCall['arguments'] {
  if (!raw) {return {}}
  try {
    const value: unknown = JSON.parse(raw)
    return isArgsObject(value) ? value : {}
  } catch {
    return {}
  }
}

/**
 * The conversation as the page shows it: prompts, collapsible turn traces (thinking, intermediate replies and tool calls),
 * final replies, `!` commands and summaries, in order. Within one assistant turn, everything before the trailing reply folds
 * into a single trace so only the final reply stays visible. System messages and other roles are left out.
 *
 * `base` is Pi's index of `view.messages[0]`: ids count from it, so loading a page before this one leaves every id alone.
 */
export function blocksOf(view: SessionView, t: Translate = translator('en'), base = 0): Array<Block> {
  const results = new Map<string, ToolResultMessage>()
  for (const message of view.messages) {
    if (message.role === 'toolResult') {results.set(message.toolCallId, message)}
  }
  const blocks: Array<Block> = []
  const turns = new Map(view.turns.map((turn) => [turn.timestamp, turn.durationMs]))
  let metrics: TurnMetrics = {}
  let interactive = false
  type TurnItem = TraceItem | Extract<Block, { kind: 'text' }>
  let turn: Array<TurnItem> = []
  let notice: string | undefined
  let folded: FoldedTrace | undefined
  const flush = (atEnd = false) => {
    interactive = false
    if (turn.length === 0 && !folded) {return}
    const tail = turn.at(-1)
    const finalText = tail?.kind === 'text' ? tail : undefined
    const prefix = finalText ? turn.slice(0, -1) : turn
    if (folded || prefix.length > 0) {
      const items: Array<TraceItem> = prefix.map((item) =>
        item.kind === 'text' ? { kind: 'message', step: { id: item.id, text: item.text } } : item,
      )
      const id = folded ? `trace-m${folded.from}` : `trace-${items[0].step.id}`
      if (folded?.expired) {notice = t('transcript.defaultExpired')}
      blocks.push({ kind: 'trace', id, items, ...(folded && { folded }), ...(notice && { notice }) })
      notice = undefined
    }
    if (finalText) {blocks.push(finalText)}
    if ((!atEnd || !view.running) && (metrics.durationMs !== undefined || metrics.tokens !== undefined)) {
      const first = turn[0]
      const firstId = folded ? `m${folded.from}` : first.kind === 'text' ? first.id : first.step.id
      blocks.push({ kind: 'metrics', id: `metrics-${finalText?.id ?? firstId}`, metrics })
    }
    folded = undefined
    metrics = {}
    turn = []
  }

  // Only the newest assistant message can still have a tool running: one followed by anything but tool results was cut off,
  // e.g. by a server restart, and its unanswered calls will never get a result.
  let newest = view.messages.length - 1
  while (newest >= 0 && view.messages[newest].role === 'toolResult') {newest--}
  const assistant = (message: AssistantMessage, id: string, streaming: boolean, open = streaming) => {
    if (message.folded) {folded = message.folded}
    const durationMs = turns.get(message.timestamp)
    if (durationMs !== undefined) {metrics = { ...metrics, durationMs: (metrics.durationMs ?? 0) + durationMs }}
    if (message.usage) {metrics = { ...metrics, tokens: (metrics.tokens ?? 0) + message.usage.totalTokens, cost: (metrics.cost ?? 0) + message.usage.cost.total }}
    const presentation = message.interactiveUnavailable ? undefined : message.bangentView
    interactive = presentation || message.interactiveUnavailable ? false : (message.interactiveReply ?? interactive)
    const viewProgram = !streaming && message.stopReason === 'stop' && presentation?.version === 2 && typeof presentation.program === 'string'
      ? presentation.program : undefined
    const originalReplyId = !streaming && message.stopReason === 'stop' && message.interactiveReply === false &&
      !message.bangentView && !message.bangentProposal && !message.interactiveUnavailable && message.content.length === 1
      ? message.originalReplyId : undefined
    const runs = replyRuns(message, interactive)
    let run = 0
    message.content.forEach((block, index) => {
      const lastInMessage = index === message.content.length - 1
      if (block.type === 'text') {
        const combined = runs?.[run]
        if (combined && index !== combined.last) {return}
        run++
        const text = combined?.text ?? block.text
        if (text.trim() === '') {return}
        const live = interactive && (runs === undefined || runs?.length === 1) ? openUIEnvelope(text, streaming && lastInMessage) : null
        const eligible = lastInMessage && (streaming || message.stopReason === 'stop')
        const source = message.folded ? `m${message.folded.answer}` : id
        turn.push({ kind: 'text', id: `${source}:${message.folded?.slot ?? combined?.first ?? index}`, text: live?.answer ?? text, streaming: streaming && lastInMessage,
          ...(live && { program: eligible ? live.program : null }),
          ...(originalReplyId && { originalReplyId }),
          ...(!live && lastInMessage && viewProgram && !/```|~~~/.test(text) && { viewProgram, answerId: presentation?.id }) })
      } else if (block.type === 'thinking') {
        if (block.thinking.trim() === '') {return}
        turn.push({ kind: 'thinking', step: { id: `${id}:${index}`, text: block.thinking, streaming: streaming && lastInMessage } })
      } else {
        const result = results.get(block.id)
        const run = view.tools[block.id]
        const args = streaming && Object.keys(block.arguments).length === 0 ? parsedArgs(view.partialArgs[index]) : block.arguments
        const status: StepStatus = result ? (result.isError ? 'failed' : 'done') : run ? (run.running ? 'running' : run.isError ? 'failed' : 'done') : streaming ? 'streaming' : open && view.running ? 'running' : 'failed'
        const output = result && !result.outputDeferred ? { content: result.content, details: result.details } : (run?.result ?? run?.partialResult)
        if (block.name === 'project_default' && status === 'failed' && (result ?? run?.result)?.details === expiredProjectDefault) {
          notice = t('transcript.defaultExpired')
        }
        const detail = block.name === 'follow_up' ? { name: t('follow.trace'), args: {} } : {
          name: block.name === 'project_default' ? t('defaults.trace') : block.name,
          args, ...(output && { output }), ...(result?.outputDeferred && { outputDeferred: true as const }),
        }
        turn.push({
          kind: 'tool',
          step: { id: block.id, ...detail, status, ...(run?.durationMs !== undefined && { durationMs: run.durationMs }) },
        })
      }
    })
    if (!streaming && message.interactiveUnavailable) {
      flush()
      const readable = message.content.some(part => part.type === 'text' && part.text.trim())
      blocks.push({ kind: 'note', id: `${id}:unavailable`, tone: 'muted', text: t(readable ? 'transcript.editorUnavailable' : 'transcript.noAnswer') })
    }
    if (message.stopReason === 'error') {
      flush()
      blocks.push({ kind: 'note', id: `${id}:error`, text: message.errorMessage ?? t('transcript.error'), tone: 'error' })
    } else if (message.stopReason === 'aborted') {
      flush()
      blocks.push({ kind: 'note', id: `${id}:aborted`, text: t('transcript.stopped'), tone: 'muted' })
    }
  }

  let position = base
  view.messages.forEach((message: AgentMessage, index) => {
    position += messageSpan(message)
    const id = `m${position - 1}`
    switch (message.role) {
      case 'user': {
        flush()
        const text = textOf(message.content)
        interactive = wantsInteractiveReply(text)
        blocks.push({ kind: 'user', id, text, images: imagesOf(message.content) })
        return
      }
      case 'assistant':
        return assistant(message, id, false, index === newest && !view.streaming)
      case 'bashExecution':
        flush()
        blocks.push({
          kind: 'bash',
          id,
          command: message.command,
          output: message.output,
          ...(message.exitCode !== undefined && { exitCode: message.exitCode }),
          running: false,
          cancelled: message.cancelled,
        })
        return
      case 'custom': {
        if (!message.display) {return}
        flush()
        const checks = checkLines(message)
        const digest = digestSources(message)
        const content = textOf(message.content)
        const text = digest ? content.split('\n').map((line, index) => index % 2 === 1 ? readablePrompt(line) || t('memory.untitled') : line).join('\n') : content
        blocks.push({ kind: 'note', id, text, tone: 'muted', ...(checks && { checks }), ...(digest && { digest }) })
        return
      }
      case 'compactionSummary':
        flush()
        blocks.push({ kind: 'summary', id, title: t('transcript.compacted'), text: message.summary })
        return
      case 'branchSummary':
        flush()
        blocks.push({ kind: 'summary', id, title: t('transcript.branch'), text: message.summary })
        return
      default:
        return
    }
  })
  if (view.streaming) {assistant(view.streaming, `m${position}`, true)}
  // Before the next prompt lands, the completed answer's metrics still belong to the previous turn.
  const awaitingPrompt = view.currentAnswer && view.awaitingResponse && !view.streaming
  flush(!awaitingPrompt)
  if (view.bash) {blocks.push({ kind: 'bash', id: `bash-${view.bash.id}`, command: view.bash.command, output: view.bash.output, running: true, cancelled: false })}
  return blocks
}

const asString = (value: unknown) => (typeof value === 'string' && value !== '' ? value : undefined)

/** What a step worked on: the file it touched, else the command or pattern it ran. */
export function stepTarget(step: ToolStep): string | undefined {
  const { args } = step
  return asString(args.path) ?? asString(args.file_path) ?? asString(args.command) ?? asString(args.pattern)
}

export function stepText(step: ToolStep): string {
  const target = stepTarget(step)
  return target ? `${step.name} ${target}` : step.name
}

/** The unified diff an edit produced, from Pi's `edit` result. */
export function stepDiff(step: ToolStep): string | undefined {
  const details = step.output?.details
  if (details === null || typeof details !== 'object') {return undefined}
  const { patch } = details as { patch?: unknown }
  return typeof patch === 'string' && patch !== '' ? patch : undefined
}

// Pi edits one file per patch. After the first hunk header even --- and +++ mark body lines.
function editSigns(step: ToolStep) {
  const patch = stepDiff(step) ?? ''
  const hunk = patch.search(/^@@/m)
  return hunk < 0 ? patch.matchAll(/^(?!\+\+\+|---)[+-]/gm) : patch.slice(hunk).matchAll(/^[+-]/gm)
}

export function editReviewPath(step: ToolStep, sessionId?: string): string | undefined {
  if (step.name !== 'edit' || step.status !== 'done') {return undefined}
  const path = asString(step.args.path) ?? asString(step.args.file_path)
  if (!path?.trim()) {return undefined}
  // Compact history only tells us an edit succeeded. Don't fetch or promise a diff until opened.
  if (!step.output) {return step.outputDeferred && sessionId !== undefined ? path : undefined}
  return editSigns(step).next().done ? undefined : path
}

export type EditReview = { step: ToolStep; path: string; position: number }

export function editReviews(items: ReadonlyArray<TraceItem>, sessionId?: string, folded?: FoldedTrace) {
  const saved = sessionId ? folded?.edits : undefined
  const offset = saved ? saved.total - saved.recent.length : 0
  const edits: Array<EditReview> = []
  for (const { id, path } of saved?.recent ?? []) {
    const step: ToolStep = { id, name: 'edit', args: { path }, status: 'done', outputDeferred: true }
    edits.push({ step, path, position: offset + edits.length + 1 })
  }
  for (const item of items) {
    if (item.kind !== 'tool') {continue}
    const path = editReviewPath(item.step, sessionId)
    if (path) {edits.push({ step: item.step, path, position: offset + edits.length + 1 })}
  }
  return { earlier: edits.slice(0, -inlineEditLimit), recent: edits.slice(-inlineEditLimit), total: offset + edits.length }
}

export function stepOutputText(step: ToolStep): string {
  return (step.output?.content ?? []).flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
}

export const isStepLive = (step: ToolStep) => step.status === 'running' || step.status === 'streaming'

export type ToolGroupStats = { count: number; running: boolean; failures: number; durationMs?: number; current?: ToolStep }

export function toolGroupStats(steps: ReadonlyArray<ToolStep>): ToolGroupStats {
  const current = steps.filter(isStepLive).at(-1)
  const durations = steps.flatMap((step) => step.durationMs === undefined ? [] : [step.durationMs])
  return {
    count: steps.length,
    running: current !== undefined,
    failures: current ? 0 : steps.filter((step) => step.status === 'failed').length,
    ...(durations.length > 0 && { durationMs: durations.reduce((sum, ms) => sum + ms, 0) }),
    ...(current && { current }),
  }
}

export function formatDuration(ms: number | undefined): string {
  if (ms === undefined) {return ''}
  if (ms < 1000) {return `${Math.round(ms)}ms`}
  return `${(ms / 1000).toFixed(1)}s`
}

const calls = (count: number, t: Translate) => count === 1 ? t('trace.callOne', { count }) : t('trace.callMany', { count })

export function formatToolSummary(
  { count, durationMs, current }: Pick<ToolGroupStats, 'count' | 'durationMs' | 'current'>,
  steps: ReadonlyArray<ToolStep>,
  t: Translate = translator('en'),
): string {
  const only = steps.length === 1 ? steps[0] : undefined
  const single = only ? stepText(only) : undefined
  const parts = [single && single.length <= 40 ? single : only ? only.name : calls(count, t)]
  if (durationMs !== undefined) {parts.push(formatDuration(durationMs))}
  if (current && count > 1) {parts.push(current.name)}
  return parts.join(' · ')
}

/** Added and removed line counts from a tool step's unified patch, if any. */
export function stepDiffStats(step: ToolStep): { added: number; removed: number } | undefined {
  let added = 0
  let removed = 0
  for (const [sign] of editSigns(step)) {
    if (sign === '+') {added += 1}
    else {removed += 1}
  }
  return added > 0 || removed > 0 ? { added, removed } : undefined
}

/** First meaningful line of a thinking block, collapsed to single spaces. */
export function thinkingPreview(text: string): string {
  const line = text
    .split('\n')
    .map((part) => part.trim())
    .find((part) => part !== '')
  return line ? line.replaceAll(/\s+/g, ' ') : ''
}

export type TraceStats = {
  toolCount: number
  thoughtCount: number
  messageCount: number
  thinking: boolean
  running: boolean
  failures: number
  durationMs?: number
  currentTool?: ToolStep
}

const toolSteps = (items: ReadonlyArray<TraceItem>) => items.flatMap((item) => item.kind === 'tool' ? [item.step] : [])

export function traceStats(items: ReadonlyArray<TraceItem>): TraceStats {
  const tools = toolSteps(items)
  const thoughts = items.flatMap((item) => item.kind === 'thinking' ? [item.step] : [])
  const messageCount = items.filter((item) => item.kind === 'message').length
  const stats = toolGroupStats(tools)
  const thinking = thoughts.some((step) => step.streaming)
  const running = thinking || stats.running
  return {
    toolCount: stats.count,
    thoughtCount: thoughts.length,
    messageCount,
    thinking,
    running,
    failures: running ? 0 : stats.failures,
    ...(stats.durationMs !== undefined && { durationMs: stats.durationMs }),
    ...(stats.current && { currentTool: stats.current }),
  }
}

const messagesLabel = (count: number, t: Translate) => count === 1 ? t('trace.messageOne', { count }) : t('trace.messageMany', { count })

export function formatTraceSummary(stats: TraceStats, items: ReadonlyArray<TraceItem>, pending = false, t: Translate = translator('en'), countsOnly = false): string {
  if (stats.toolCount === 0) {
    if (stats.messageCount === 0) {return stats.thinking || pending ? t('trace.thinkingEllipsis') : t('trace.thought')}
    const msg = messagesLabel(stats.messageCount, t)
    if (stats.thoughtCount === 0) {return msg}
    return `${stats.thinking || pending ? t('trace.thinkingEllipsis') : t('trace.thought')} · ${msg}`
  }
  const tools = toolSteps(items)
  const only = !countsOnly && tools.length === 1 ? tools[0] : undefined
  const single = only ? stepText(only) : undefined
  const head = single && single.length <= 40 ? single : only ? only.name : calls(stats.toolCount, t)
  const parts = [stats.messageCount > 0 ? `${head}, ${messagesLabel(stats.messageCount, t)}` : head]
  if (stats.durationMs !== undefined) {parts.push(formatDuration(stats.durationMs))}
  if (stats.currentTool && stats.toolCount > 1) {parts.push(stats.currentTool.name)}
  const summary = parts.join(' · ')
  if (stats.thoughtCount === 0) {return summary}
  if (stats.currentTool) {return summary}
  if (stats.thinking || pending) {return `${t('trace.thinkingEllipsis')} · ${summary}`}
  return `${t('trace.thought')} · ${summary}`
}

/** Screen-reader copy for a trace status change. */
export function formatTraceAnnouncement(stats: TraceStats, t: Translate = translator('en')): string {
  if (stats.running) {return stats.currentTool ? t('trace.runningStep', { step: stepText(stats.currentTool) }) : t('trace.thinking')}
  if (stats.toolCount === 0) {return stats.messageCount > 0 ? t('trace.folded', { messages: messagesLabel(stats.messageCount, t) }) : t('trace.finishedThinking')}
  return formatToolAnnouncement({
    count: stats.toolCount,
    running: false,
    failures: stats.failures,
    ...(stats.durationMs !== undefined && { durationMs: stats.durationMs }),
  }, t)
}

/** Screen-reader copy for a status change. */
const failuresLabel = (count: number, t: Translate) => count === 1 ? t('trace.failureOne', { count }) : t('trace.failureMany', { count })

export function formatToolAnnouncement(stats: ToolGroupStats, t: Translate = translator('en')): string {
  if (stats.running) {return stats.current ? t('trace.runningStep', { step: stepText(stats.current) }) : t('trace.running')}
  const callsText = calls(stats.count, t)
  if (stats.durationMs === undefined) {
    return stats.failures > 0
      ? t('trace.finishedFailures', { calls: callsText, failures: failuresLabel(stats.failures, t) })
      : t('trace.finished', { calls: callsText })
  }
  const duration = formatDuration(stats.durationMs)
  if (stats.failures > 0) {return t('trace.finishedWith', { calls: callsText, duration, failures: failuresLabel(stats.failures, t) })}
  return t('trace.finishedIn', { calls: callsText, duration })
}
