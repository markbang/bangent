import type { AgentMessage, ContextUsage, SessionView, TokenTotals } from '@bangent/protocol'
import { translator } from '../i18n/translate'
import type { Locale, Translate } from '../i18n/translate'

/** `999`, `8.2k`, `1.2M`: short enough for a caption, precise where it matters. */
export function formatTokens(tokens: number): string {
  if (tokens < 1000) {return String(tokens)}
  if (tokens < 1_000_000) {return `${Number((tokens / 1000).toFixed(tokens < 10_000 ? 1 : 0))}k`}
  return `${Number((tokens / 1_000_000).toFixed(1))}M`
}

export function formatCost(cost: number): string {
  return cost < 0.01 ? `$${cost.toFixed(4)}` : `$${cost.toFixed(2)}`
}

/** Share of the prompt served from cache, out of everything the model had to read. */
export function cacheHitRate(tokens: TokenTotals): number | null {
  const prompt = tokens.input + tokens.cacheRead + tokens.cacheWrite
  return prompt === 0 ? null : Math.round((tokens.cacheRead / prompt) * 100)
}

/**
 * Output tokens per second of the newest finished turn: the output its messages report over the time the server measured Pi
 * spending on it. Undefined until a turn has finished with output tokens.
 */
export function outputSpeed(view: Pick<SessionView, 'turns' | 'messages'>): number | undefined {
  const turn = view.turns.at(-1)
  if (turn === undefined || turn.durationMs <= 0) {return undefined}
  const before = view.turns.at(-2)?.timestamp ?? -Infinity
  const output = view.messages.reduce(
    (total, message: AgentMessage) =>
      message.role === 'assistant' && message.timestamp > before && message.timestamp <= turn.timestamp ? total + (message.usage?.output ?? 0) : total,
    0,
  )
  return output === 0 ? undefined : (output * 1000) / turn.durationMs
}

export function contextText(context: ContextUsage, t: Translate = translator('en'), locale: Locale = 'en') {
  const numbers = new Intl.NumberFormat(locale === 'zh' ? 'zh-CN' : 'en-US')
  const window = numbers.format(context.contextWindow)
  if (context.tokens === null) {
    return {
      full: `— / ${formatTokens(context.contextWindow)}`,
      percent: '—',
      label: t('compose.contextWaiting', { window }),
    }
  }
  const percent = context.percent ?? (context.tokens / context.contextWindow) * 100
  const rounded = Math.round(percent)
  return {
    full: `${formatTokens(context.tokens)} / ${formatTokens(context.contextWindow)}`,
    percent: `${rounded}%`,
    label: t('compose.context', { tokens: numbers.format(context.tokens), window, percent: rounded }),
  }
}
