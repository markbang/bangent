import { Button, Icon, IconButton } from '@bangent/ui'
import { border, color, motion, radius, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import Markdown, { RuleType } from 'markdown-to-jsx/react'
import type { MarkdownToJSX } from 'markdown-to-jsx/react'
import { Fragment, memo, useEffect, useMemo, useRef, useState } from 'react'
import type { PropsWithChildren } from 'react'
import { useI18n } from '../i18n/locale'
import { warn } from '../warn'
import { diffFoldLimits, diffLineStats, foldDiffLines, isDiffBlock } from './diff-preview'
import { diffLineTone, useDiffLimit } from './diff-view'
import { FileLink } from './file-preview'
import { analyzeStreamingMarkdown } from './markdown-stream'
import { findMatchOffsets } from './transcript-search'
import { renderHighlightedLines, renderHighlightedText, useAutoExpandForSearch, useTranscriptSearch } from './transcript-search-context'
import type { TranscriptSearchContextValue } from './transcript-search-context'

const reducedMotion = '@media (prefers-reduced-motion: reduce)'

const styles = create({
  body: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr)',
    gap: space.md,
    minWidth: 0,
    maxWidth: '100%',
    fontFamily: type.font,
    fontSize: type.bodySize,
    lineHeight: type.bodyLineHeight,
    overflowWrap: 'anywhere',
  },
  paragraph: { margin: 0, maxWidth: '72ch', whiteSpace: 'pre-wrap' },
  heading: { margin: 0, fontSize: type.headingSize, lineHeight: type.headingLineHeight, fontWeight: type.headingWeight },
  subheading: { margin: 0, fontSize: type.bodySize, fontWeight: type.headingWeight },
  list: { margin: 0, paddingInlineStart: '2ch', minWidth: 0 },
  code: {
    paddingInline: space.xs,
    borderRadius: space.xs,
    backgroundColor: color.surface2,
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
  },
  codeFrame: {
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
    width: '100%',
    maxWidth: '100%',
    boxSizing: 'border-box',
    borderWidth: border.hairline,
    borderStyle: 'solid',
    borderColor: color.hairline,
    borderRadius: radius.sm,
    backgroundColor: color.paper,
    overflow: 'hidden',
  },
  codeHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
    minWidth: 0,
    paddingBlock: space.xs,
    paddingInlineStart: space.md,
    paddingInlineEnd: space.xs,
    borderBottomWidth: border.hairline,
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
  },
  codeMeta: {
    display: 'inline-flex',
    alignItems: 'baseline',
    gap: space.sm,
    minWidth: 0,
    overflow: 'hidden',
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
    color: color.ink3,
  },
  codeLang: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  diffStats: {
    display: 'inline-flex',
    alignItems: 'baseline',
    gap: space.xs,
    flexShrink: 0,
    fontVariantNumeric: 'tabular-nums',
  },
  block: {
    boxSizing: 'border-box',
    width: '100%',
    maxWidth: '100%',
    minWidth: 0,
    minHeight: `calc(${type.terminalSize} * ${type.terminalLineHeight} + ${space.md} * 2)`,
    margin: 0,
    paddingBlock: space.md,
    paddingInline: space.lg,
    overflowX: 'auto',
    whiteSpace: 'pre',
    backgroundColor: color.paper,
    color: color.ink2,
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.terminalLineHeight,
  },
  blockCode: {
    fontFamily: 'inherit',
  },
  diffLine: {
    display: 'block',
  },
  added: { color: color.ok },
  removed: { color: color.bad },
  meta: { color: color.ink3 },
  foldBar: {
    borderTopWidth: border.hairline,
    borderTopStyle: 'solid',
    borderTopColor: color.hairline,
    padding: space.xs,
  },
  foldButton: {
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink2,
  },
  chevron: {
    display: 'inline-flex',
    transitionProperty: 'transform',
    transitionDuration: { default: motion.fast, [reducedMotion]: '0s' },
    transitionTimingFunction: motion.ease,
  },
  chevronOpen: {
    transform: 'rotate(180deg)',
  },
  quote: { margin: 0, paddingInlineStart: space.lg, color: color.ink2 },
  link: { color: color.iris, textUnderlineOffset: '0.16em' },
  tableScroll: { minWidth: 0, maxWidth: '100%', overflowX: 'auto' },
  cell: { paddingInlineEnd: space.lg, paddingBlock: space.xs, textAlign: 'start', verticalAlign: 'top' },
})

function useCopyText(text: string) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const copy = () => {
    try {
      void navigator.clipboard
        .writeText(text)
        .then(() => {
          setCopied(true)
          clearTimeout(timer.current)
          timer.current = setTimeout(() => setCopied(false), 1500)
        })
        .catch((error: unknown) => warn('Copying code failed', error))
    } catch (error) {
      warn('The clipboard is unavailable', error)
    }
  }
  return { copied, copy }
}

function diffLineStyle(line: string) {
  const tone = diffLineTone(line)
  if (tone === 'meta') {return styles.meta}
  if (tone === 'added') {return styles.added}
  if (tone === 'removed') {return styles.removed}
  return null
}

interface ReplySearchScope {
  blockId: string
  stepId?: string
}

function CodeBlock({
  lang,
  code,
  codeBlockIndex,
  searchScope,
  scopeId,
}: {
  lang: string | undefined
  code: string
  codeBlockIndex?: number
  searchScope?: ReplySearchScope
  scopeId?: string
}) {
  const { t } = useI18n()
  const { copied, copy } = useCopyText(code)
  const isDiff = isDiffBlock(lang, code)
  const limit = useDiffLimit(diffFoldLimits)
  const [expanded, setExpanded] = useState(false)
  const search = useTranscriptSearch()
  const shouldAutoExpand = Boolean(
    isDiff
    && searchScope
    && codeBlockIndex !== undefined
    && search?.activeMatch?.expand.diff
    && search.activeMatch.expand.blockId === searchScope.blockId
    && search.activeMatch.expand.stepId === searchScope.stepId
    && search.activeMatch.expand.codeBlockIndex === codeBlockIndex,
  )
  useAutoExpandForSearch(expanded, setExpanded, shouldAutoExpand, search)
  const codeSlot = codeBlockIndex !== undefined ? `code:${codeBlockIndex}` : undefined

  const diffData = useMemo(() => {
    if (!isDiff) {return null}
    const lines = code.split('\n')
    return {
      stats: diffLineStats(lines),
      fold: foldDiffLines(lines, limit, expanded),
    }
  }, [isDiff, code, limit, expanded])

  const label = lang?.trim() || (isDiff ? 'diff' : '')

  if (diffData) {
    const folded = diffData.fold.foldable && !expanded
    const renderedLines = renderHighlightedLines(diffData.fold.lines, search, scopeId, codeSlot)
    return (
      <div
        data-testid="diff-block"
        data-folded={folded ? 'true' : 'false'}
        data-language={label || undefined}
        {...props(styles.codeFrame)}
      >
        <div {...props(styles.codeHeader)}>
          <span {...props(styles.codeMeta)}>
            <span {...props(styles.codeLang)}>{label}</span>
            {diffData.stats.added > 0 || diffData.stats.removed > 0 ? (
              <span {...props(styles.diffStats)}>
                {diffData.stats.added > 0 ? <span {...props(styles.added)}>+{diffData.stats.added}</span> : null}
                {diffData.stats.removed > 0 ? <span {...props(styles.removed)}>-{diffData.stats.removed}</span> : null}
              </span>
            ) : null}
          </span>
          <IconButton
            data-testid="code-copy"
            active={copied}
            label={copied ? t('files.copied') : t('transcript.copyCode')}
            name={copied ? 'check' : 'copy'}
            onClick={copy}
          />
        </div>
        <pre data-testid="diff-block-content" {...props(styles.block)}>
          <code {...props(styles.blockCode)}>
            {diffData.fold.lines.map((line, index) => (
              <span key={index} {...props(styles.diffLine, diffLineStyle(line))}>
                {renderedLines[index]}
              </span>
            ))}
          </code>
        </pre>
        {diffData.fold.foldable ? (
          <div {...props(styles.foldBar)}>
            <Button
              variant="quiet"
              block
              data-testid="diff-fold-toggle"
              aria-expanded={expanded}
              style={styles.foldButton}
              onClick={() => setExpanded((open) => !open)}
            >
              <span aria-hidden="true" {...props(styles.chevron, expanded && styles.chevronOpen)}>
                <Icon name="chevron-down" tone="inherit" />
              </span>
              {expanded ? t('transcript.collapseDiff') : t('transcript.expandDiff', { count: diffData.fold.hiddenCount })}
            </Button>
          </div>
        ) : null}
      </div>
    )
  }

  const highlightedCode = search && scopeId && codeSlot
    ? renderHighlightedText(code, search, scopeId, codeSlot).nodes
    : code

  return (
    <div data-testid="code-block" data-language={label || undefined} {...props(styles.codeFrame)}>
      <div {...props(styles.codeHeader)}>
        <span {...props(styles.codeMeta)}>
          {label ? <span {...props(styles.codeLang)}>{label}</span> : null}
        </span>
        <IconButton
          data-testid="code-copy"
          active={copied}
          label={copied ? t('files.copied') : t('transcript.copyCode')}
          name={copied ? 'check' : 'copy'}
          onClick={copy}
        />
      </div>
      <pre {...props(styles.block)}>
        <code {...props(styles.blockCode)}>{code ? highlightedCode : ' '}</code>
      </pre>
    </div>
  )
}

/** Words that look like a path: with a directory or an extension. Only files the project holds become links. */
const pathPattern = /(?<![\w.:/@%-])((?:\/|\.\/)?(?:(?:[\p{L}\p{N}_-][\p{L}\p{N}_.-]*\/)+[\p{L}\p{N}_-](?:[\p{L}\p{N}_.-]*[\p{L}\p{N}_-])?|[\p{L}\p{N}_-][\p{L}\p{N}_.-]*\.[\p{L}\p{N}]+))(?![\w/@%-])/u

const options: MarkdownToJSX.Options = {
  forceBlock: true,
  disableParsingRawHTML: true,
  preserveFrontmatter: true,
  wrapper: null,
  renderRule(next, node, _renderChildren, state) {
    if (node.type === RuleType.text && !state.inAnchor) {
      const parts = node.text.split(pathPattern)
      if (parts.length > 1) {return <Fragment key={state.key}>{parts.map((part, i) => i % 2 ? <FileLink key={i} path={part} /> : part)}</Fragment>}
    }
    if (node.type === RuleType.codeInline) {return <code key={state.key} {...props(styles.code)}><FileLink path={node.text} /></code>}
    if (node.type === RuleType.codeBlock) {return <CodeBlock key={state.key} lang={node.lang} code={node.text} />}
    return next()
  },
  overrides: {
    p: { props: props(styles.paragraph) },
    h1: { component: 'h2', props: props(styles.heading) },
    h2: { props: props(styles.heading) },
    h3: { props: props(styles.heading) },
    h4: { props: props(styles.subheading) },
    h5: { props: props(styles.subheading) },
    h6: { props: props(styles.subheading) },
    ul: { props: props(styles.list) },
    ol: { props: props(styles.list) },
    code: { props: props(styles.code) },
    blockquote: { props: props(styles.quote) },
    a: ({ href, children }: PropsWithChildren<{ href?: string }>) => href && /^https?:\/\//i.test(href)
      ? <a href={href} target="_blank" rel="noreferrer" {...props(styles.link)}>{children}</a>
      : <FileLink path={href ?? ''}>{children}</FileLink>,
    // Opening saved replies must not make requests on the user's behalf.
    img: ({ alt, src }: { alt?: string; src?: string }) => <FileLink path={src ?? ''}>{alt || src}</FileLink>,
    table: ({ children }: PropsWithChildren) => <div {...props(styles.tableScroll)}><table>{children}</table></div>,
    th: ({ children }: PropsWithChildren) => <th {...props(styles.cell)}>{children}</th>,
    td: ({ children }: PropsWithChildren) => <td {...props(styles.cell)}>{children}</td>,
  },
}

const liveOptions = { ...options, optimizeForStreaming: true }

function createSearchMarkdownOptions(
  base: MarkdownToJSX.Options,
  search: TranscriptSearchContextValue,
  searchScope: ReplySearchScope,
  scopeId: string,
): MarkdownToJSX.Options {
  let proseOccurrence = 0
  let codeBlockIndex = 0
  return {
    ...base,
    renderRule(next, node, _renderChildren, state) {
      if (node.type === RuleType.text) {
        if (!state.inAnchor) {
          const parts = node.text.split(pathPattern)
          if (parts.length > 1) {
            const totalHits = findMatchOffsets(node.text, search.query).length
            const splitHits = parts.reduce((sum, part) => sum + findMatchOffsets(part, search.query).length, 0)
            if (totalHits === splitHits) {
              return (
                <Fragment key={state.key}>
                  {parts.map((part, i) => {
                    const rendered = renderHighlightedText(part, search, scopeId, 'prose', proseOccurrence)
                    proseOccurrence = rendered.nextOccurrence
                    return i % 2 ? <FileLink key={i} path={part}>{rendered.nodes}</FileLink> : <Fragment key={i}>{rendered.nodes}</Fragment>
                  })}
                </Fragment>
              )
            }
          }
        }
        const rendered = renderHighlightedText(node.text, search, scopeId, 'prose', proseOccurrence)
        proseOccurrence = rendered.nextOccurrence
        return <Fragment key={state.key}>{rendered.nodes}</Fragment>
      }
      if (node.type === RuleType.codeInline) {
        const rendered = renderHighlightedText(node.text, search, scopeId, 'prose', proseOccurrence)
        proseOccurrence = rendered.nextOccurrence
        return <code key={state.key} {...props(styles.code)}><FileLink path={node.text}>{rendered.nodes}</FileLink></code>
      }
      if (node.type === RuleType.codeBlock) {
        const currentIndex = codeBlockIndex++
        return (
          <CodeBlock
            key={state.key}
            lang={node.lang}
            code={node.text}
            codeBlockIndex={currentIndex}
            searchScope={searchScope}
            scopeId={scopeId}
          />
        )
      }
      return next()
    },
  }
}

export const ReplyText = memo(function ReplyText({
  text,
  streaming,
  searchScope,
}: {
  text: string
  streaming: boolean
  searchScope?: ReplySearchScope
}) {
  const prepared = useMemo(() => analyzeStreamingMarkdown(text, streaming).text, [text, streaming])
  const search = useTranscriptSearch()
  const baseOptions = streaming ? liveOptions : options
  const scopeId = searchScope ? (searchScope.stepId ? `${searchScope.blockId}:${searchScope.stepId}` : searchScope.blockId) : undefined
  const activeOptions = search && searchScope && scopeId
    ? createSearchMarkdownOptions(baseOptions, search, searchScope, scopeId)
    : baseOptions
  return (
    <div data-testid="assistant-text" {...props(styles.body)}>
      <Markdown options={activeOptions}>{prepared}</Markdown>
    </div>
  )
})
