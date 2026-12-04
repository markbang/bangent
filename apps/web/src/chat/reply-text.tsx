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

function CodeBlock({ lang, code }: { lang: string | undefined; code: string }) {
  const { t } = useI18n()
  const { copied, copy } = useCopyText(code)
  const isDiff = isDiffBlock(lang, code)
  const limit = useDiffLimit(diffFoldLimits)
  const [expanded, setExpanded] = useState(false)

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
                {line || ' '}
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
        <code {...props(styles.blockCode)}>{code || ' '}</code>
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

export const ReplyText = memo(function ReplyText({ text, streaming }: { text: string; streaming: boolean }) {
  const prepared = useMemo(() => analyzeStreamingMarkdown(text, streaming).text, [text, streaming])
  return (
    <div data-testid="assistant-text" {...props(styles.body)}>
      <Markdown options={streaming ? liveOptions : options}>{prepared}</Markdown>
    </div>
  )
})
