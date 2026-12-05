import { diffFoldLimits, diffPreviewLimits, isDiffBlock, leadingMetaCount } from './diff-preview'
import type { DiffPreviewLimit } from './diff-preview'
import { analyzeStreamingMarkdown } from './markdown-stream'
import { stepDiff, stepOutputText, stepTarget } from './transcript'
import type { Block } from './transcript'

export type SearchMatchSource =
  | 'user'
  | 'assistant'
  | 'code'
  | 'diff'
  | 'tool-name'
  | 'tool-output'
  | 'thinking'
  | 'bash'
  | 'summary'
  | 'note'

export interface SearchExpandTarget {
  /** Block id in `blocksOf(...)`. */
  blockId: string
  /** Step id when the match sits inside a `trace` block. */
  stepId?: string
  /** True when the outer tool trace disclosure must expand. */
  trace: boolean
  /** True when a step disclosure inside a multi-item trace must expand. */
  step: boolean
  /** True when a summary disclosure must expand. */
  summary: boolean
  /** True when a folded diff block (fenced diff or tool edit diff) must expand. */
  diff: boolean
  /** 0-based fenced code/diff block index inside its ReplyText. */
  codeBlockIndex?: number
}

export interface SearchMatch {
  /** Stable identifier matching `data-search-match-id` on the rendered `<mark>`. */
  id: string
  /** Block id in `blocksOf(...)`. */
  blockId: string
  /** Logical slot within its scope (e.g. `user`, `prose`, `code:0`, `tool-output:call1`). */
  slot: string
  /** 0-based occurrence index of the query inside this slot. */
  occurrence: number
  source: SearchMatchSource
  /** Collapsible ancestors that must expand before this match is visible. */
  expand: SearchExpandTarget
}

export interface TextMatchOffset {
  start: number
  end: number
}

export interface TextMatchPart {
  text: string
  /** Present when this segment is a match; 0-based within the split string. */
  matchIndex?: number
}

export type MarkdownSearchSegment =
  | { kind: 'prose'; text: string }
  | { kind: 'code'; lang: string; code: string; isDiff: boolean; codeBlockIndex: number }

export function makeSearchMatchId(scopeId: string, slot: string, occurrence: number): string {
  return `${scopeId}::${slot}::${occurrence}`
}

/** Finds all non-overlapping, case-insensitive occurrences of `rawQuery` in `text`. */
export function findMatchOffsets(text: string, rawQuery: string): Array<TextMatchOffset> {
  if (rawQuery.trim() === '' || text.length === 0) {return []}
  const haystack = text.toLowerCase()
  const needle = rawQuery.toLowerCase()
  if (needle.length === 0) {return []}
  const offsets: Array<TextMatchOffset> = []
  let pos = 0
  while (pos <= haystack.length - needle.length) {
    const found = haystack.indexOf(needle, pos)
    if (found === -1) {break}
    const end = Math.min(found + needle.length, text.length)
    offsets.push({ start: found, end })
    pos = found + needle.length
  }
  return offsets
}

/** Splits `text` into plain and matched fragments for rendering `<mark>` highlights. */
export function splitTextMatches(text: string, rawQuery: string): Array<TextMatchPart> {
  const offsets = findMatchOffsets(text, rawQuery)
  if (offsets.length === 0) {
    return text.length > 0 ? [{ text }] : []
  }
  const parts: Array<TextMatchPart> = []
  let cursor = 0
  offsets.forEach((offset, index) => {
    if (offset.start > cursor) {
      parts.push({ text: text.slice(cursor, offset.start) })
    }
    parts.push({ text: text.slice(offset.start, offset.end), matchIndex: index })
    cursor = offset.end
  })
  if (cursor < text.length) {
    parts.push({ text: text.slice(cursor) })
  }
  return parts
}

type FenceOpen = {
  char: '`' | '~'
  length: number
  lang: string
}

function parseFenceOpen(line: string): FenceOpen | null {
  let indent = 0
  while (indent < line.length && indent < 3 && line[indent] === ' ') {indent++}
  if (indent >= line.length) {return null}
  const ch = line[indent]
  if (ch !== '`' && ch !== '~') {return null}
  let len = 0
  while (indent + len < line.length && line[indent + len] === ch) {len++}
  if (len < 3) {return null}
  const rest = line.slice(indent + len)
  if (ch === '`' && rest.includes('`')) {return null}
  const lang = rest.trim().split(/\s+/, 1)[0] ?? ''
  return { char: ch, length: len, lang }
}

function isFenceClose(line: string, open: FenceOpen): boolean {
  let indent = 0
  while (indent < line.length && indent < 3 && line[indent] === ' ') {indent++}
  let len = 0
  while (indent + len < line.length && line[indent + len] === open.char) {len++}
  if (len < open.length) {return false}
  for (let i = indent + len; i < line.length; i++) {
    if (line[i] !== ' ' && line[i] !== '\t') {return false}
  }
  return true
}

/** Splits prepared markdown into prose chunks and fenced code/diff blocks in render order. */
export function extractMarkdownSegments(markdown: string, streaming: boolean): Array<MarkdownSearchSegment> {
  const prepared = analyzeStreamingMarkdown(markdown, streaming).text
  if (prepared.length === 0) {return []}
  const lines = prepared.split('\n')
  const segments: Array<MarkdownSearchSegment> = []
  let proseLines: Array<string> = []
  let open: FenceOpen | null = null
  let codeLines: Array<string> = []
  let codeBlockIndex = 0

  const flushProse = () => {
    if (proseLines.length === 0) {return}
    segments.push({ kind: 'prose', text: proseLines.join('\n') })
    proseLines = []
  }

  for (const line of lines) {
    if (open === null) {
      const fence = parseFenceOpen(line)
      if (fence !== null) {
        flushProse()
        open = fence
        codeLines = []
      } else {
        proseLines.push(line)
      }
    } else if (isFenceClose(line, open)) {
      const code = codeLines.join('\n')
      segments.push({
        kind: 'code',
        lang: open.lang,
        code,
        isDiff: isDiffBlock(open.lang, code),
        codeBlockIndex: codeBlockIndex++,
      })
      open = null
      codeLines = []
    } else {
      codeLines.push(line)
    }
  }
  if (open !== null) {
    const code = codeLines.join('\n')
    segments.push({
      kind: 'code',
      lang: open.lang,
      code,
      isDiff: isDiffBlock(open.lang, code),
      codeBlockIndex,
    })
  } else {
    flushProse()
  }
  return segments
}

/** Strips unrendered markdown punctuation (link URLs, heading hashes, fences) so prose counts align with visible text. */
function visibleProseText(prose: string): string {
  return prose
    .replaceAll(/!\[([^\]]*)\]\([^)]*\)/g, (_full, alt: string) => alt)
    .replaceAll(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replaceAll(/^ {0,3}#{1,6}[ \t]+/gm, '')
    .replaceAll(/^ {0,3}>[ \t]?/gm, '')
    .replaceAll(/`([^`\n]+)`/g, '$1')
    .replaceAll(/\*\*|__|~~/g, '')
}

/** True when `lineIndex` would be hidden behind the fold button under `limit`. */
export function isDiffLineFolded(lines: ReadonlyArray<string>, lineIndex: number, limit: DiffPreviewLimit): boolean {
  const maxVisible = 'total' in limit ? limit.total : leadingMetaCount(lines) + limit.body
  return lines.length > maxVisible && lineIndex >= maxVisible
}

function isLineFoldedInAnyViewport(
  lines: ReadonlyArray<string>,
  lineIndex: number,
  limits: { desktop: DiffPreviewLimit; compact: DiffPreviewLimit },
): boolean {
  return isDiffLineFolded(lines, lineIndex, limits.compact) || isDiffLineFolded(lines, lineIndex, limits.desktop)
}

function appendPlainMatches(
  out: Array<SearchMatch>,
  text: string,
  query: string,
  options: {
    scopeId: string
    blockId: string
    slot: string
    source: SearchMatchSource
    expand: SearchExpandTarget
  },
): void {
  const offsets = findMatchOffsets(text, query)
  for (let occurrence = 0; occurrence < offsets.length; occurrence++) {
    out.push({
      id: makeSearchMatchId(options.scopeId, options.slot, occurrence),
      blockId: options.blockId,
      slot: options.slot,
      occurrence,
      source: options.source,
      expand: options.expand,
    })
  }
}

function appendDiffMatches(
  out: Array<SearchMatch>,
  diffText: string,
  query: string,
  options: {
    scopeId: string
    blockId: string
    slot: string
    limits: { desktop: DiffPreviewLimit; compact: DiffPreviewLimit }
    baseExpand: Omit<SearchExpandTarget, 'diff'>
  },
): void {
  const lines = diffText.split('\n')
  let occurrence = 0
  lines.forEach((line, lineIndex) => {
    const offsets = findMatchOffsets(line, query)
    if (offsets.length === 0) {return}
    const diff = isLineFoldedInAnyViewport(lines, lineIndex, options.limits)
    for (let i = 0; i < offsets.length; i++) {
      out.push({
        id: makeSearchMatchId(options.scopeId, options.slot, occurrence),
        blockId: options.blockId,
        slot: options.slot,
        occurrence,
        source: 'diff',
        expand: { ...options.baseExpand, diff },
      })
      occurrence += 1
    }
  })
}

function appendMarkdownMatches(
  out: Array<SearchMatch>,
  markdown: string,
  streaming: boolean,
  query: string,
  options: {
    scopeId: string
    blockId: string
    baseExpand: Omit<SearchExpandTarget, 'diff' | 'codeBlockIndex'>
  },
): void {
  const segments = extractMarkdownSegments(markdown, streaming)
  let proseOccurrence = 0
  for (const segment of segments) {
    if (segment.kind === 'prose') {
      const visible = visibleProseText(segment.text)
      const offsets = findMatchOffsets(visible, query)
      for (let i = 0; i < offsets.length; i++) {
        out.push({
          id: makeSearchMatchId(options.scopeId, 'prose', proseOccurrence),
          blockId: options.blockId,
          slot: 'prose',
          occurrence: proseOccurrence,
          source: 'assistant',
          expand: { ...options.baseExpand, diff: false },
        })
        proseOccurrence += 1
      }
    } else if (segment.isDiff) {
      appendDiffMatches(out, segment.code, query, {
        scopeId: options.scopeId,
        blockId: options.blockId,
        slot: `code:${segment.codeBlockIndex}`,
        limits: diffFoldLimits,
        baseExpand: { ...options.baseExpand, codeBlockIndex: segment.codeBlockIndex },
      })
    } else {
      appendPlainMatches(out, segment.code, query, {
        scopeId: options.scopeId,
        blockId: options.blockId,
        slot: `code:${segment.codeBlockIndex}`,
        source: 'code',
        expand: { ...options.baseExpand, diff: false, codeBlockIndex: segment.codeBlockIndex },
      })
    }
  }
}

/** Searches all loaded transcript blocks in reading order, recording auto-expand targets for collapsed traces and diffs. */
export function searchTranscriptBlocks(blocks: ReadonlyArray<Block>, rawQuery: string): Array<SearchMatch> {
  if (rawQuery.trim() === '') {return []}
  const matches: Array<SearchMatch> = []

  for (const block of blocks) {
    switch (block.kind) {
      case 'user':
        appendPlainMatches(matches, block.text, rawQuery, {
          scopeId: block.id,
          blockId: block.id,
          slot: 'user',
          source: 'user',
          expand: { blockId: block.id, trace: false, step: false, summary: false, diff: false },
        })
        break

      case 'text':
        appendMarkdownMatches(matches, block.text, block.streaming, rawQuery, {
          scopeId: block.id,
          blockId: block.id,
          baseExpand: { blockId: block.id, trace: false, step: false, summary: false },
        })
        break

      case 'trace': {
        const singleThought = block.items.length === 1 && block.items[0]?.kind === 'thinking'
        const singleMessage = block.items.length === 1 && block.items[0]?.kind === 'message'

        for (const item of block.items) {
          if (item.kind === 'thinking') {
            appendPlainMatches(matches, item.step.text, rawQuery, {
              scopeId: block.id,
              blockId: block.id,
              slot: `thinking:${item.step.id}`,
              source: 'thinking',
              expand: {
                blockId: block.id,
                stepId: item.step.id,
                trace: true,
                step: !singleThought,
                summary: false,
                diff: false,
              },
            })
          } else if (item.kind === 'message') {
            appendMarkdownMatches(matches, item.step.text, false, rawQuery, {
              scopeId: `${block.id}:${item.step.id}`,
              blockId: block.id,
              baseExpand: {
                blockId: block.id,
                stepId: item.step.id,
                trace: true,
                step: !singleMessage,
                summary: false,
              },
            })
          } else {
            const { step } = item
            const headerExpand: SearchExpandTarget = {
              blockId: block.id,
              stepId: step.id,
              trace: true,
              step: false,
              summary: false,
              diff: false,
            }
            appendPlainMatches(matches, step.name, rawQuery, {
              scopeId: block.id,
              blockId: block.id,
              slot: `tool-name:${step.id}`,
              source: 'tool-name',
              expand: headerExpand,
            })
            const target = stepTarget(step)
            if (target) {
              appendPlainMatches(matches, target, rawQuery, {
                scopeId: block.id,
                blockId: block.id,
                slot: `tool-target:${step.id}`,
                source: 'tool-name',
                expand: headerExpand,
              })
            }

            const diff = step.status === 'done' ? stepDiff(step) : undefined
            if (diff !== undefined) {
              appendDiffMatches(matches, diff, rawQuery, {
                scopeId: block.id,
                blockId: block.id,
                slot: `tool-diff:${step.id}`,
                limits: diffPreviewLimits,
                baseExpand: {
                  blockId: block.id,
                  stepId: step.id,
                  trace: true,
                  step: true,
                  summary: false,
                },
              })
            } else {
              const outputText = stepOutputText(step)
              if (outputText) {
                appendPlainMatches(matches, outputText, rawQuery, {
                  scopeId: block.id,
                  blockId: block.id,
                  slot: `tool-output:${step.id}`,
                  source: 'tool-output',
                  expand: {
                    blockId: block.id,
                    stepId: step.id,
                    trace: true,
                    step: true,
                    summary: false,
                    diff: false,
                  },
                })
              }
            }
          }
        }
        break
      }

      case 'bash':
        appendPlainMatches(matches, block.command, rawQuery, {
          scopeId: block.id,
          blockId: block.id,
          slot: 'bash-command',
          source: 'bash',
          expand: { blockId: block.id, trace: false, step: false, summary: false, diff: false },
        })
        if (block.output) {
          appendPlainMatches(matches, block.output.replace(/\n$/, ''), rawQuery, {
            scopeId: block.id,
            blockId: block.id,
            slot: 'bash-output',
            source: 'bash',
            expand: { blockId: block.id, trace: false, step: false, summary: false, diff: false },
          })
        }
        break

      case 'summary':
        appendPlainMatches(matches, block.text, rawQuery, {
          scopeId: block.id,
          blockId: block.id,
          slot: 'summary',
          source: 'summary',
          expand: { blockId: block.id, trace: false, step: false, summary: true, diff: false },
        })
        break

      case 'note':
        appendPlainMatches(matches, block.text, rawQuery, {
          scopeId: block.id,
          blockId: block.id,
          slot: 'note',
          source: 'note',
          expand: { blockId: block.id, trace: false, step: false, summary: false, diff: false },
        })
        break

      case 'metrics':
        break
    }
  }

  return matches
}

/** Moves forward (+1) or backward (-1) across matches with wrap-around. Returns -1 when empty. */
export function stepSearchIndex(current: number, total: number, delta: 1 | -1): number {
  if (total <= 0) {return -1}
  const base = current < 0 || current >= total ? 0 : current
  return (((base + delta) % total) + total) % total
}

/** Clamps an active match index into `[0, total - 1]`, or `-1` when there are no matches. */
export function clampSearchIndex(current: number, total: number): number {
  if (total <= 0) {return -1}
  if (current < 0) {return 0}
  if (current >= total) {return total - 1}
  return current
}

/** Formats the restrained `current / total` counter (`0 / 0` when empty). */
export function formatSearchCount(activeIndex: number, total: number): string {
  if (total <= 0) {return '0 / 0'}
  const safe = clampSearchIndex(activeIndex, total)
  return `${safe + 1} / ${total}`
}
