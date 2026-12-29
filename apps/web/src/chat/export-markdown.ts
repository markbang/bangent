import type { SessionView } from '@bangent/sdk'
import { translator } from '../i18n/translate'
import type { Translate } from '../i18n/translate'
import { blocksOf, formatDuration, stepDiffStats, stepTarget } from './transcript'
import type { ToolStep } from './transcript'

const windowsReservedNames = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
])

const maxSlugLength = 80
const maxToolTargetLength = 120

/**
 * Redacts credentials, tokens, cookies, internal service URLs, and host/container filesystem paths
 * so exported Markdown never leaks secrets or server/host internals.
 */
export function sanitizeMarkdownText(text: string): string {
  return text
    .replaceAll(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
      '[redacted-private-key]',
    )
    .replaceAll(/\b((?:set-)?cookie\s*:\s*)([^\r\n]+)/gi, '$1[redacted]')
    .replaceAll(/\b(bangent_(?:session|csrf)\s*=\s*)([^\s;,"'`]+)/gi, '$1[redacted]')
    .replaceAll(/\b(authorization\s*:\s*)(?:bearer|basic)\s+[^\s,"'`]+/gi, '$1[redacted]')
    .replaceAll(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}\b/g, '$1 [redacted]')
    .replaceAll(
      /("(?:api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|session[_-]?token|sandbox[_-]?token|agent[_-]?token|secret(?:[_-]?key)?|client[_-]?secret|private[_-]?key|password|cookie|csrf[_-]?token|authorization)"\s*:\s*")([^"\r\n]+)(")/gi,
      '$1[redacted]$3',
    )
    .replaceAll(
      /\b([A-Z0-9_]*(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|REFRESH_TOKEN|SANDBOX_TOKEN|AGENT_TOKEN|CSRF_TOKEN|SECRET_KEY|CLIENT_SECRET|PRIVATE_KEY|PASSWORD)\s*[:=]\s*['"]?)([^\s'",;\r\n]+)(['"]?)/gi,
      '$1[redacted]$3',
    )
    .replaceAll(
      /\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g,
      '[redacted]',
    )
    .replaceAll(
      /\bhttps?:\/\/(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:internal|local|localhost|lan|svc(?:\.cluster\.local)?)|localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|agent|sandbox|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(?::\d+)?(?=[/?#]|$|[\s)"'`<>])(?:\/[^\s)"'`<>]*)?/gi,
      '[redacted-url]',
    )
    .replaceAll(
      /(^|[\s"'`([=:,])(\/(?:home|Users|root|workspace|data|var|etc|tmp|private\/tmp|opt|srv|proc|sys)(?:\/[^\s"'`)\],;<>]*)?)/g,
      '$1[redacted-path]',
    )
    .replaceAll(
      /(^|[\s"'`([=:,])([A-Za-z]:\\(?:Users|Windows|Program Files|tmp|workspace|data)(?:\\[^\s"'`)\],;<>]*)?)/gi,
      '$1[redacted-path]',
    )
}

function longestBacktickRun(text: string): number {
  let longest = 0
  for (const match of text.matchAll(/`+/g)) {
    if (match[0].length > longest) {longest = match[0].length}
  }
  return longest
}

/** Wraps `code` in a Markdown fenced code block whose backtick fence is strictly longer than any backtick run in `code`. */
export function fenceCode(code: string, info = ''): string {
  const normalized = code.replaceAll('\r\n', '\n').replaceAll('\r', '\n')
  const body = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized
  const fence = '`'.repeat(Math.max(3, longestBacktickRun(body) + 1))
  const safeInfo = info.replaceAll(/[`\r\n]/g, '').trim()
  return body === '' ? `${fence}${safeInfo}\n${fence}` : `${fence}${safeInfo}\n${body}\n${fence}`
}

/** Formats a single-line inline code span safely even when `value` contains backticks. */
function inlineCode(value: string): string {
  const singleLine = value.replaceAll(/[\r\n]+/g, ' ').trim()
  const ticks = '`'.repeat(longestBacktickRun(singleLine) + 1)
  const needsPadding = singleLine.startsWith('`') || singleLine.endsWith('`') || singleLine.startsWith(' ') || singleLine.endsWith(' ')
  return needsPadding ? `${ticks} ${singleLine} ${ticks}` : `${ticks}${singleLine}${ticks}`
}

/**
 * Ensures any fenced code block opened inside a message is properly closed before the next turn heading,
 * while preserving valid nested fences (e.g. triple backticks inside a 4-backtick block).
 */
export function closeUnclosedFence(text: string): string {
  const normalized = text.replaceAll('\r\n', '\n').replaceAll('\r', '\n')
  let open: { char: '`' | '~'; length: number } | undefined
  for (const line of normalized.split('\n')) {
    if (!open) {
      const opening = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/.exec(line)
      if (!opening) {continue}
      const marker = opening[1]
      const info = opening[2] ?? ''
      const char = marker[0] === '~' ? '~' : '`'
      if (char === '`' && info.includes('`')) {continue}
      open = { char, length: marker.length }
    } else {
      const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
      if (closing && closing[1][0] === open.char && closing[1].length >= open.length) {
        open = undefined
      }
    }
  }
  if (!open) {return normalized}
  const suffix = open.char.repeat(open.length)
  return normalized.endsWith('\n') ? `${normalized}${suffix}` : `${normalized}\n${suffix}`
}

function sanitizeSingleLine(value: string): string {
  return sanitizeMarkdownText(value)
    .replaceAll(/[\r\n]+/g, ' ')
    .replaceAll(/^#+\s*/g, '')
    .trim()
}

/** Builds a safe `<slug>.md` filename from a session title, keeping Unicode letters/digits and falling back when empty. */
export function exportMarkdownFilename(title: string | undefined, fallback = 'conversation'): string {
  const raw = sanitizeSingleLine(title ?? '').replace(/\.md$/i, '')
  const slug = raw
    .normalize('NFKC')
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, maxSlugLength)
    .replaceAll(/-+$/g, '')
  if (slug === '' || windowsReservedNames.has(slug)) {
    return `${fallback}.md`
  }
  return `${slug}.md`
}

function toolStatusLabel(status: ToolStep['status'], t: Translate): string {
  switch (status) {
    case 'done':
      return t('trace.statusDone')
    case 'failed':
      return t('trace.statusFailed')
    case 'running':
    case 'streaming':
      return t('trace.statusRunning')
  }
}

function formatToolBullet(step: ToolStep, t: Translate): string {
  const name = inlineCode(sanitizeSingleLine(step.name) || 'tool')
  const rawTarget = stepTarget(step)
  const safeTarget = rawTarget ? sanitizeSingleLine(rawTarget) : undefined
  const target = safeTarget
    ? ` ${inlineCode(safeTarget.length > maxToolTargetLength ? `${safeTarget.slice(0, maxToolTargetLength - 1)}…` : safeTarget)}`
    : ''
  const meta: Array<string> = [toolStatusLabel(step.status, t)]
  const diff = stepDiffStats(step)
  if (diff) {meta.push(`+${diff.added} / -${diff.removed}`)}
  if (step.durationMs !== undefined) {meta.push(formatDuration(step.durationMs))}
  return `- ${name}${target} (${meta.join(', ')})`
}

export type FormatSessionMarkdownInput = {
  title?: string
  view: SessionView
  t?: Translate
}

/** Formats a session transcript as clean, readable, secret-free Markdown. */
export function formatSessionMarkdown({ title, view, t = translator('en') }: FormatSessionMarkdownInput): string {
  const heading = sanitizeSingleLine(title ?? '') || t('export.untitled')
  const sections: Array<string> = [`# ${heading}`]
  let currentSpeaker: 'user' | 'assistant' | null = null

  const openAssistant = () => {
    if (currentSpeaker !== 'assistant') {
      sections.push(`## ${t('export.assistant')}`)
      currentSpeaker = 'assistant'
    }
  }

  for (const block of blocksOf(view, t)) {
    switch (block.kind) {
      case 'user': {
        sections.push(`## ${t('common.you')}`)
        currentSpeaker = 'user'
        const body = closeUnclosedFence(sanitizeMarkdownText(block.text)).trim()
        if (body !== '') {sections.push(body)}
        if (block.images.length > 0) {
          const note = block.images.length === 1
            ? t('export.imagesOne')
            : t('export.imagesMany', { count: block.images.length })
          sections.push(`_${note}_`)
        }
        break
      }
      case 'trace': {
        let tools: Array<string> = []
        const flushTools = () => {
          if (!tools.length) {return}
          openAssistant()
          sections.push([`**${t('export.tools')}**`, ...tools].join('\n'))
          tools = []
        }
        for (const item of block.items) {
          if (item.kind === 'tool') {tools.push(formatToolBullet(item.step, t))}
          if (item.kind === 'message') {
            const body = closeUnclosedFence(sanitizeMarkdownText(item.step.text)).trim()
            if (body === '') {continue}
            flushTools()
            openAssistant()
            sections.push(body)
          }
        }
        flushTools()
        break
      }
      case 'text': {
        const body = closeUnclosedFence(sanitizeMarkdownText(block.text)).trim()
        if (body === '') {break}
        openAssistant()
        sections.push(body)
        break
      }
      case 'bash': {
        currentSpeaker = null
        sections.push(`## ${t('export.command')}`, fenceCode(sanitizeMarkdownText(block.command), 'sh'))
        const output = sanitizeMarkdownText(block.output).trimEnd()
        if (output !== '') {
          sections.push(fenceCode(output))
        }
        if (block.cancelled) {
          sections.push(`_${t('transcript.cancelled')}_`)
        } else if (block.exitCode !== undefined && block.exitCode !== 0) {
          sections.push(`_${t('transcript.exit', { code: block.exitCode })}_`)
        }
        break
      }
      case 'summary': {
        currentSpeaker = null
        const summaryTitle = sanitizeSingleLine(block.title)
        if (summaryTitle !== '') {sections.push(`## ${summaryTitle}`)}
        const body = closeUnclosedFence(sanitizeMarkdownText(block.text)).trim()
        if (body !== '') {sections.push(body)}
        break
      }
      case 'note': {
        const body = sanitizeMarkdownText(block.text).trim()
        if (body === '') {break}
        const note = block.checks || block.digest ? fenceCode(body, 'text') : body
        sections.push(note.split('\n').map((line) => (line === '' ? '>' : `> ${line}`)).join('\n'))
        break
      }
      case 'metrics':
        break
    }
  }

  return `${sections.join('\n\n')}\n`
}

/** Triggers a browser download of a UTF-8 Markdown file. */
export function downloadMarkdownFile(filename: string, markdown: string): void {
  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.rel = 'noopener'
  link.style.display = 'none'
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
