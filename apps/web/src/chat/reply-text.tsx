import { Button, focusRing, Icon, IconButton } from '@bangent/ui'
import { border, breakpoint, color, motion, radius, size, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { CatchBoundary, Link } from '@tanstack/react-router'
import Markdown, { RuleType, parser } from 'markdown-to-jsx/react'
import type { MarkdownToJSX } from 'markdown-to-jsx/react'
import { Fragment, isValidElement, lazy, memo, Suspense, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, PropsWithChildren, ReactNode } from 'react'
import { useI18n } from '../i18n/locale'
import { warn } from '../warn'
import { diffFoldLimits, diffLineStats, foldDiffLines, isDiffBlock } from './diff-preview'
import { DiffRows, useDiffLimit } from './diff-view'
import { FileLink } from './file-preview'
import { PreviewContext } from './preview-context'
import { ReplyEditsContext } from './reply-edits'
import { analyzeStreamingMarkdown } from './markdown-stream'
import type { TextMatchOffset } from './history-search'
import { markRange, useAutoExpandForSearch, useTranscriptSearch } from './transcript-search-context'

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
  paragraph: { margin: 0, lineHeight: '1.73', whiteSpace: 'pre-wrap', textWrap: 'pretty' },
  strong: { fontWeight: type.sectionWeight, color: color.ink },
  highlight: {
    paddingInline: '0.18em',
    borderRadius: space.xs,
    color: color.ink,
    backgroundColor: `color-mix(in srgb, ${color.emberWash} 86%, ${color.ember})`,
    fontWeight: type.controlWeight,
    boxDecorationBreak: 'clone',
  },
  rule: {
    marginBlock: space.sm,
    marginInline: 0,
    borderWidth: 0,
    height: border.hairline,
    backgroundColor: color.hairline,
  },
  footnotes: { color: color.ink2, fontSize: type.captionSize, lineHeight: type.captionLineHeight },
  reference: {
    color: color.iris,
    fontSize: type.captionSize,
    fontWeight: type.controlWeight,
    lineHeight: 0,
    content: { '::before': '"["', '::after': '"]"' },
  },
  heading: {
    margin: 0,
    paddingBlockStart: { default: space.md, ':first-child': 0 },
    fontSize: type.headingSize,
    lineHeight: type.headingLineHeight,
    fontWeight: type.headingWeight,
    letterSpacing: type.headingTracking,
    textWrap: 'balance',
  },
  title: {
    fontSize: { default: type.titleSize, [breakpoint.compact]: `calc((${type.titleSize} + ${type.sectionSize}) / 2)` },
    fontWeight: type.sectionWeight,
    lineHeight: type.titleLineHeight,
  },
  section: {
    fontSize: type.sectionSize,
    lineHeight: type.sectionLineHeight,
    letterSpacing: type.sectionTracking,
    fontWeight: type.sectionWeight,
  },
  subheading: { margin: 0, fontSize: type.bodySize, fontWeight: type.headingWeight },
  list: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr)',
    gap: space.sm,
    margin: 0,
    paddingInlineStart: '1.75em',
    minWidth: 0,
    listStyleType: 'disc',
  },
  ordered: { listStyleType: 'decimal', paddingInlineStart: 'max(1.75em, 3ch)', gap: space.md },
  item: {
    listStyleType: { default: 'inherit', ':has(> input[type="checkbox"]:first-child)': 'none' },
    color: { default: 'inherit', '::marker': color.ink2 },
    fontWeight: { default: 'inherit', '::marker': type.controlWeight },
  },
  task: {
    marginBlock: 0,
    marginInlineStart: '-1.75em',
    marginInlineEnd: '0.45em',
    width: '1em',
    height: '1em',
    fontSize: 'inherit',
    verticalAlign: '-0.13em',
    accentColor: color.iris,
    pointerEvents: 'none',
  },
  code: {
    paddingInline: space.xs,
    paddingBlock: '0.1em',
    boxDecorationBreak: 'clone',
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
    borderRadius: radius.lg,
    backgroundColor: `color-mix(in srgb, ${color.surface2} 50%, ${color.surface})`,
    overflow: 'hidden',
  },
  compactFrame: { flexDirection: 'row-reverse', alignItems: 'center' },
  codeHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
    minWidth: 0,
    minHeight: size.control,
    paddingInlineStart: space.lg,
    paddingInlineEnd: space.xs,
    borderBottomWidth: border.hairline,
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
  },
  compactHeader: { paddingInlineStart: 0, borderBottomWidth: 0, flexShrink: 0 },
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
    backgroundColor: color.surface,
    borderRadius: radius.sm,
    paddingInline: space.xs,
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
    color: color.ink,
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: '1.68',
  },
  blockCode: {
    fontFamily: 'inherit',
  },
  diffCode: { display: 'block', width: 'max-content', minWidth: '100%' },
  diffBlock: { paddingInline: 0 },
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
  quote: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr)',
    gap: space.sm,
    marginInline: 0,
    marginBlock: space.xs,
    paddingInlineStart: space.lg,
    borderInlineStartWidth: border.rule,
    borderInlineStartStyle: 'solid',
    borderInlineStartColor: `color-mix(in srgb, ${color.iris} 45%, ${color.surface})`,
    color: color.ink2,
  },
  link: { color: color.iris, textUnderlineOffset: '0.16em' },
  tableScroll: { minWidth: 0, maxWidth: '100%', overflowX: 'auto' },
  table: { width: '100%', borderSpacing: 0 },
  cell: {
    paddingInline: { default: space.md, [breakpoint.compact]: space.sm },
    paddingBlock: '0.625em',
    borderBottomWidth: border.hairline,
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
    textAlign: 'start',
    verticalAlign: 'top',
    fontVariantNumeric: 'tabular-nums',
  },
  header: {
    backgroundColor: `color-mix(in srgb, ${color.surface2} 50%, ${color.surface})`,
    color: color.ink2,
    fontWeight: type.headingWeight,
    borderStartStartRadius: { default: 0, ':first-child': radius.md },
    borderStartEndRadius: { default: 0, ':last-child': radius.md },
  },
  center: { textAlign: 'center' },
  right: { textAlign: 'right' },
  left: { textAlign: 'left' },
  shortCell: { whiteSpace: 'nowrap' },
})

function cellLength(content: unknown): number {
  if (typeof content === 'string') {return content.length}
  if (Array.isArray(content)) {return content.reduce<number>((sum, part) => sum + cellLength(part), 0)}
  if (isValidElement<PropsWithChildren>(content)) {return cellLength(content.props.children)}
  return Infinity
}

type CellProps = PropsWithChildren<{ style?: CSSProperties }>

function cellProps({ children, style }: CellProps, header = false) {
  const align = style?.textAlign
  return props(styles.cell, header && styles.header, cellLength(children) <= 12 && styles.shortCell,
    align === 'center' && styles.center, align === 'right' && styles.right, align === 'left' && styles.left)
}

const SyntaxCode = lazy(() => import('./syntax-code').catch(() => ({
  default: ({ code }: { code: string }) => code,
})))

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

function CodeBlock({ lang, code, range, source = false, streaming = false }: {
  streaming?: boolean
  lang: string | undefined
  code: string
  range?: TextMatchOffset
  source?: boolean
}) {
  const { t } = useI18n()
  const { copied, copy } = useCopyText(code)
  const isDiff = !source && isDiffBlock(lang, code)
  const limit = useDiffLimit(diffFoldLimits)
  const [expanded, setExpanded] = useState(false)
  const search = useTranscriptSearch()
  const lines = useMemo(() => isDiff ? code.split('\n') : [], [isDiff, code])
  const preview = useMemo(() => foldDiffLines(lines, limit, false), [lines, limit])
  const needsExpand = range && preview.foldable && range.end > preview.lines.join('\n').length
  useAutoExpandForSearch(expanded, setExpanded, needsExpand ? search : null)
  const diffData = useMemo(() => isDiff ? { stats: diffLineStats(lines), fold: expanded ? foldDiffLines(lines, limit, true) : preview } : null, [isDiff, lines, limit, expanded, preview])

  const label = source ? t('search.markdownSource') : (lang?.trim() || (isDiff ? 'diff' : ''))

  if (diffData) {
    const folded = diffData.fold.foldable && !expanded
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
        <pre data-testid="diff-block-content" {...props(styles.block, styles.diffBlock)}>
          <code {...props(styles.blockCode, styles.diffCode)}><DiffRows lines={diffData.fold.lines} range={range} /></code>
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

  const compact = !label && !code.includes('\n')
  const highlight = label && !streaming && !range && !source && code.length > 0 && code.length <= 16_384

  return (
    <div data-testid="code-block" data-language={label || undefined} {...props(styles.codeFrame, compact && styles.compactFrame)}>
      <div {...props(styles.codeHeader, compact && styles.compactHeader)}>
        {!compact && <span {...props(styles.codeMeta)}><span {...props(styles.codeLang)}>{label}</span></span>}
        <IconButton
          data-testid="code-copy"
          active={copied}
          label={copied ? t('files.copied') : t('transcript.copyCode')}
          name={copied ? 'check' : 'copy'}
          onClick={copy}
        />
      </div>
      <pre {...props(styles.block)}>
        <code {...props(styles.blockCode)}>{highlight
          ? <Suspense fallback={code}><SyntaxCode code={code} language={label} /></Suspense>
          : markRange(code || ' ', range)}</code>
      </pre>
    </div>
  )
}

/** Words that look like a path: with a directory or an extension. Only files the project holds become links. */
const pathPattern = /(?<![\w.:/@%-])((?:\/|\.\/)?(?:(?:[\p{L}\p{N}_-][\p{L}\p{N}_.-]*\/)+[\p{L}\p{N}_-](?:[\p{L}\p{N}_.-]*[\p{L}\p{N}_-])?|[\p{L}\p{N}_-][\p{L}\p{N}_.-]*\.[\p{L}\p{N}]+))(?![\w/@%-])/u

function ReplyLink({ href = '', children }: PropsWithChildren<{ href?: string }>) {
  const preview = useContext(PreviewContext)
  if (/^https?:\/\//i.test(href)) {
    return <a href={href} target="_blank" rel="noreferrer" {...props(styles.link)}>{children}</a>
  }
  const sessionId = /^\/s\/([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})$/i.exec(href)?.[1]
  if (preview && sessionId) {
    return <Link to="/s/$sessionId" params={{ sessionId }} {...props(styles.link, focusRing.ring)}>{children}</Link>
  }
  return <FileLink path={href}>{children}</FileLink>
}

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
    h1: { component: 'h2', props: props(styles.heading, styles.title) },
    h2: { props: props(styles.heading, styles.section) },
    h3: { props: props(styles.heading) },
    h4: { props: props(styles.subheading) },
    h5: { props: props(styles.subheading) },
    h6: { props: props(styles.subheading) },
    strong: { props: props(styles.strong) },
    mark: { props: props(styles.highlight) },
    hr: { props: props(styles.rule) },
    sup: { props: props(styles.reference) },
    footer: { props: props(styles.footnotes) },
    ul: { props: props(styles.list) },
    ol: { props: props(styles.list, styles.ordered) },
    li: { props: props(styles.item) },
    input: { props: { ...props(styles.task), tabIndex: -1 } },
    code: { props: props(styles.code) },
    blockquote: { props: props(styles.quote) },
    a: ReplyLink,
    // Opening saved replies must not make requests on the user's behalf.
    img: ({ alt, src }: { alt?: string; src?: string }) => <FileLink path={src ?? ''}>{alt || src}</FileLink>,
    table: ({ children }: PropsWithChildren) => <div {...props(styles.tableScroll)}><table {...props(styles.table)}>{children}</table></div>,
    th: (cell: CellProps) => <th {...cellProps(cell, true)}>{cell.children}</th>,
    td: (cell: CellProps) => <td {...cellProps(cell)}>{cell.children}</td>,
  },
}

const liveOptions: MarkdownToJSX.Options = {
  ...options,
  optimizeForStreaming: true,
  renderRule(next, node, renderChildren, state) {
    if (node.type === RuleType.codeBlock) {return <CodeBlock key={state.key} lang={node.lang} code={node.text} streaming />}
    return options.renderRule?.(next, node, renderChildren, state)
  },
}

const normalize = (text: string) => text.replaceAll(/\r\n?/g, '\n')

/** The renderer has no source positions. Accept the probe only if it leaves the parsed document unchanged. */
function selectedMarkdown(prepared: string, source: string, range: TextMatchOffset) {
  const start = normalize(source.slice(0, range.start)).length
  const match = normalize(source.slice(range.start, range.end))
  const end = start + match.length
  if (prepared.slice(start, end) !== match) {return undefined}
  const marker = '\uE000\uE001'
  if (prepared.includes(marker)) {return undefined}
  const probed = prepared.slice(0, start) + marker + match + marker + prepared.slice(end)
  let supported = false
  const hasMarkedText = (text: string) => {
    const begin = text.indexOf(marker)
    return begin !== -1 && text.indexOf(marker, begin + marker.length) !== -1
  }
  const parsed = JSON.stringify(parser(probed, options), (_key, value: unknown) => {
    if (value !== null && typeof value === 'object' && 'type' in value && 'text' in value
      && (value.type === RuleType.text || value.type === RuleType.codeInline || value.type === RuleType.codeBlock)
      && typeof value.text === 'string' && hasMarkedText(value.text)) {
      supported = true
      return { ...value, text: value.text.replaceAll(marker, '') }
    }
    return value
  })
  if (!supported || parsed !== JSON.stringify(parser(prepared, options))) {return undefined}
  const markedOptions: MarkdownToJSX.Options = {
    ...options,
    renderRule(next, node, renderChildren, state) {
      if ((node.type === RuleType.text || node.type === RuleType.codeInline || node.type === RuleType.codeBlock) && hasMarkedText(node.text)) {
        const [prefix, selected, suffix] = node.text.split(marker)
        const text = prefix + selected + suffix
        const selectedRange = { start: prefix.length, end: prefix.length + selected.length }
        if (node.type === RuleType.codeBlock) {return <CodeBlock key={state.key} lang={node.lang} code={text} range={selectedRange} />}
        if (node.type === RuleType.codeInline) {
          return <code key={state.key} {...props(styles.code)}><FileLink path={text}>{markRange(text, selectedRange)}</FileLink></code>
        }
        const parts = state.inAnchor ? [text] : text.split(pathPattern)
        let offset = 0
        return <Fragment key={state.key}>{parts.map((part, index) => {
          const nodes = markRange(part, { start: selectedRange.start - offset, end: selectedRange.end - offset })
          offset += part.length
          return index % 2 ? <FileLink key={index} path={part}>{nodes}</FileLink> : <Fragment key={index}>{nodes}</Fragment>
        })}</Fragment>
      }
      return options.renderRule?.(next, node, renderChildren, state)
    },
  }
  return { probed, markedOptions }
}

function AnswerTarget({ id, fallback, children }: PropsWithChildren<{ id: string; fallback: ReactNode }>) {
  const edits = useContext(ReplyEditsContext)
  // A historical view or a message that precedes its live edit target is not a failed editor.
  if (edits?.current ? edits.current.id !== id : edits?.resolving) {return fallback}
  return children
}

const OpenUIView = lazy(() => import('./openui-view').catch(() => ({
  default: ({ unavailable }: { unavailable: ReactNode }) => unavailable,
})))

export const ReplyText = memo(function ReplyText({ text, streaming, searchId, program, viewProgram, answerId }: {
  text: string
  streaming: boolean
  searchId?: string
  program?: string | null
  viewProgram?: string
  answerId?: string
}) {
  const { t } = useI18n()
  const search = useTranscriptSearch()
  const range = search?.markdown && searchId === `${search.messageId}:${search.messageSlot}` ? search.range : undefined
  const prepared = useMemo(() => program === undefined ? analyzeStreamingMarkdown(text, streaming).text : '', [program, text, streaming])
  const selected = useMemo(() => program === undefined && range && selectedMarkdown(prepared, text, range), [prepared, text, range, program])
  const prose = selected ? <Markdown options={selected.markedOptions}>{selected.probed}</Markdown>
    : range ? <CodeBlock lang={undefined} code={text} range={range} source />
    : <Markdown options={streaming ? liveOptions : options}>{prepared}</Markdown>
  const source = program ?? viewProgram
  const fallback = program === undefined ? prose
    : <p {...props(styles.paragraph)}>{text ? markRange(text, range) : !streaming && t('transcript.noAnswer')}</p>
  const unavailable = viewProgram ? <>{prose}<p {...props(styles.paragraph, styles.meta)}>{t('transcript.editorUnavailable')}</p></> : fallback
  const content = !source || range ? fallback : <CatchBoundary getResetKey={() => source} errorComponent={() => unavailable}>
    <Suspense fallback={fallback}>
      <OpenUIView key={streaming ? '' : answerId ?? source} version={viewProgram ? 2 : 1} program={source} answerId={answerId} streaming={streaming}
        fallback={fallback} unavailable={unavailable} />
    </Suspense>
  </CatchBoundary>
  return (
    <div data-testid="assistant-text" {...props(styles.body)}>
      {answerId ? <AnswerTarget id={answerId} fallback={fallback}>{content}</AnswerTarget> : content}
    </div>
  )
})
