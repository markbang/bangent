import { Button, Disclosure } from '@bangent/ui'
import { breakpoint, color, radius, size, space, type } from '@bangent/ui/tokens.stylex'
import type { SessionView } from '@bangent/sdk'
import * as stylex from '@stylexjs/stylex'
import { useMemo, useState } from 'react'
import { BrandMark } from '../brand-mark'
import type { Submission } from './use-submissions'
import { ReplyText } from './reply-text'
import { ToolTrace } from './tool-trace'
import { type Block, blocksOf } from './transcript'

const styles = stylex.create({
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.sm,
    margin: 0,
    padding: 0,
    listStyle: 'none',
    minWidth: 0,
  },
  user: {
    alignSelf: 'flex-end',
    maxWidth: { default: 'min(85%, 64ch)', [breakpoint.compact]: '92%' },
    minWidth: 0,
    marginBlockStart: { default: space.xl, ':first-child': 0 },
    marginBlockEnd: space.sm,
    paddingBlock: space.md,
    paddingInline: space.lg,
    borderRadius: radius.lg,
    borderEndEndRadius: radius.sm,
    backgroundColor: color.surface2,
    textAlign: 'start',
  },
  assistant: {
    display: 'grid',
    gridTemplateColumns: `${size.markSmall} minmax(0, 1fr)`,
    alignItems: 'start',
    columnGap: space.sm,
    minWidth: 0,
  },
  mark: { paddingTop: space.xs },
  markAtSummary: { paddingTop: { default: space.sm, [breakpoint.compact]: space.md } },
  content: { gridColumn: 2, minWidth: 0 },
  text: {
    margin: 0,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    fontSize: type.bodySize,
    lineHeight: type.bodyLineHeight,
  },
  images: { display: 'flex', flexWrap: 'wrap', gap: space.sm, marginBlockStart: space.sm },
  image: { display: 'block', maxWidth: '12rem', maxHeight: '8rem', borderRadius: radius.sm, objectFit: 'contain' },
  mono: {
    margin: 0,
    minWidth: 0,
    maxHeight: '40dvh',
    overflow: 'auto',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
    color: color.ink2,
  },
  command: { color: color.ink },
  caption: {
    margin: 0,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
    overflowWrap: 'anywhere',
  },
  error: { color: color.bad },
  summary: {
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
  },
})

function Collapsed({ label, text, testId }: { label: string; text: string; testId: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div data-testid={testId}>
      <Disclosure open={open} onOpenChange={setOpen} trigger={<span {...stylex.props(styles.summary)}>{label}</span>}>
        <pre {...stylex.props(styles.mono)}>{text}</pre>
      </Disclosure>
    </div>
  )
}

function AssistantBlock({ block, last, running }: { block: Exclude<Block, { kind: 'user' }>; last: boolean; running: boolean }) {
  switch (block.kind) {
    case 'text':
      return <ReplyText text={block.text} streaming={block.streaming} />
    case 'trace':
      return <ToolTrace items={block.items} pending={running && last} />
    case 'bash':
      return (
        <div data-testid="bash-run">
          <pre {...stylex.props(styles.mono)}>
            <span {...stylex.props(styles.command)}>$ {block.command}</span>
            {block.output ? `\n${block.output.replace(/\n$/, '')}` : ''}
          </pre>
          {block.running ? null : block.cancelled || (block.exitCode !== undefined && block.exitCode !== 0) ? (
            <p {...stylex.props(styles.caption, styles.error)}>{block.cancelled ? 'Cancelled' : `Exit ${block.exitCode}`}</p>
          ) : null}
        </div>
      )
    case 'summary':
      return <Collapsed testId="summary" label={block.title} text={block.text} />
    case 'note':
      return (
        <p data-testid={block.tone === 'error' ? 'reply-error' : 'reply-note'} {...stylex.props(styles.caption, block.tone === 'error' && styles.error)}>
          {block.text}
        </p>
      )
  }
}

export function MessageList({ view, pending = [], retry }: { view: SessionView; pending?: readonly Submission[]; retry?: (item: Submission) => void }) {
  const blocks = useMemo(() => blocksOf(view), [view.messages, view.streaming, view.tools, view.bash, view.partialArgs, view.running])
  return (
    <ol data-testid="message-list" aria-live="polite" {...stylex.props(styles.list)}>
      {blocks.map((block, index) => {
        if (block.kind === 'user') {
          return (
            <li key={block.id} aria-label="You" data-testid="user-message" {...stylex.props(styles.user)}>
              {block.text ? <p {...stylex.props(styles.text)}>{block.text}</p> : null}
              {block.images.length > 0 ? (
                <div {...stylex.props(styles.images)}>
                  {block.images.map((image, at) => (
                    <img key={at} data-testid="user-image" alt="" src={`data:${image.mimeType};base64,${image.data}`} {...stylex.props(styles.image)} />
                  ))}
                </div>
              ) : null}
            </li>
          )
        }
        const first = index === 0 || blocks[index - 1]?.kind === 'user'
        return (
          <li key={block.id} aria-label="Bangent" data-testid={block.kind === 'text' ? 'assistant-message' : undefined} {...stylex.props(styles.assistant)}>
            {first ? (
              <span {...stylex.props(styles.mark, block.kind === 'trace' && styles.markAtSummary)}>
                <BrandMark size="small" />
              </span>
            ) : null}
            <div {...stylex.props(styles.content)}>
              <AssistantBlock block={block} last={index === blocks.length - 1} running={view.running} />
            </div>
          </li>
        )
      })}
      {pending.map((item) => (
        <li key={item.id} aria-label="You" data-testid="pending-message" {...stylex.props(styles.user)}>
          <p {...stylex.props(styles.text)}>{item.text}</p>
          {item.files.map((file, i) => <p key={i} {...stylex.props(styles.caption)}>{file.name}</p>)}
          {item.error ? <><p role="alert" {...stylex.props(styles.caption, styles.error)}>{item.error}</p><Button variant="quiet" onClick={() => retry?.(item)}>{navigator.language.startsWith('zh') ? '重试' : 'Retry'}</Button></> : <p {...stylex.props(styles.caption)}>{navigator.language.startsWith('zh') ? '发送中…' : 'Sending…'}</p>}
        </li>
      ))}
    </ol>
  )
}
