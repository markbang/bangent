import { color, radius, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import Markdown, { RuleType } from 'markdown-to-jsx/react';
import type { MarkdownToJSX } from 'markdown-to-jsx/react';
import { FileLink } from './file-preview'
import { Fragment, memo } from 'react';
import type { PropsWithChildren } from 'react';

const styles = create({
  body: {
    display: 'grid',
    gap: space.md,
    minWidth: 0,
    fontFamily: type.font,
    fontSize: type.bodySize,
    lineHeight: type.bodyLineHeight,
    overflowWrap: 'anywhere',
  },
  paragraph: { margin: 0, maxWidth: '72ch', whiteSpace: 'pre-wrap' },
  heading: { margin: 0, fontSize: type.headingSize, lineHeight: type.headingLineHeight, fontWeight: type.headingWeight },
  subheading: { margin: 0, fontSize: type.bodySize, fontWeight: type.headingWeight },
  list: { margin: 0, paddingInlineStart: '2ch' },
  code: {
    paddingInline: space.xs,
    borderRadius: space.xs,
    backgroundColor: color.surface2,
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
  },
  block: {
    minWidth: 0,
    margin: 0,
    paddingBlock: space.md,
    paddingInline: space.lg,
    overflowX: 'auto',
    backgroundColor: color.paper,
    color: color.ink2,
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.terminalLineHeight,
    borderRadius: radius.sm,
  },
  blockCode: { fontFamily: 'inherit' },
  quote: { margin: 0, paddingInlineStart: space.lg, color: color.ink2 },
  link: { color: color.iris, textUnderlineOffset: '0.16em' },
  tableScroll: { minWidth: 0, overflowX: 'auto' },
  cell: { paddingInlineEnd: space.lg, paddingBlock: space.xs, textAlign: 'start', verticalAlign: 'top' },
})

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
    if (node.type === RuleType.codeBlock) {return <pre key={state.key} {...props(styles.block)}><code {...props(styles.blockCode)}>{node.text}</code></pre>}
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
  return (
    <div data-testid="assistant-text" {...props(styles.body)}>
      <Markdown options={streaming ? liveOptions : options}>{text}</Markdown>
    </div>
  )
})
