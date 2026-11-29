import { Icon } from '@bangent/ui'
import { breakpoint, color, radius, size, space, type } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'
import type { UIMessage } from 'ai'
import { useMemo } from 'react'
import { BrandMark } from '../brand-mark'
import { ReplyText } from './reply-text'
import { groupConversation } from './tool-groups'
import { ToolTrace } from './tool-trace'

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
  file: {
    display: 'flex',
    alignItems: 'center',
    gap: space.xs,
    margin: 0,
    fontFamily: type.monoFont,
    overflowWrap: 'anywhere',
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink2,
  },
})

export function MessageList({ messages, streaming = false }: { messages: readonly UIMessage[]; streaming?: boolean }) {
  const blocks = useMemo(() => groupConversation(messages), [messages])
  const last = blocks[blocks.length - 1]
  return (
    <ol data-testid="message-list" aria-live="polite" {...stylex.props(styles.list)}>
      {blocks.map((block, index) => {
        if (block.kind === 'user') return (
          <li key={block.id} aria-label="You" data-testid="user-message" {...stylex.props(styles.user)}>
            {block.text ? <p {...stylex.props(styles.text)}>{block.text}</p> : null}
            {block.files.map((name, index) => (
              <p key={`${index}-${name}`} data-testid="user-attachment" {...stylex.props(styles.file)}>
                <Icon name="paperclip" />{name}
              </p>
            ))}
          </li>
        )
        const isTrace = block.kind === 'tool-group'
        return (
          <li key={block.id} aria-label="Bangent" data-testid={isTrace ? undefined : 'assistant-message'} {...stylex.props(styles.assistant)}>
            {(!index || blocks[index - 1]?.kind === 'user') && (
              <span {...stylex.props(styles.mark, isTrace && styles.markAtSummary)}><BrandMark size="small" /></span>
            )}
            <div {...stylex.props(styles.content)}>
              {isTrace
                ? <ToolTrace block={block} pending={streaming && block === last} />
                : <ReplyText text={block.text} streaming={streaming && block === last} />}
            </div>
          </li>
        )
      })}
    </ol>
  )
}
