import { color, space, type } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'
import type { UIMessage } from 'ai'
import { useMemo } from 'react'
import { groupConversation } from './tool-groups'
import { ToolTrace } from './tool-trace'

const styles = stylex.create({
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.xl,
    margin: 0,
    padding: 0,
    listStyle: 'none',
    minWidth: 0,
  },
  user: {
    alignSelf: 'flex-end',
    maxWidth: '80%',
    minWidth: 0,
    textAlign: 'start',
  },
  assistant: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.md,
    minWidth: 0,
  },
  text: {
    margin: 0,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    fontSize: type.bodySize,
    lineHeight: type.bodyLineHeight,
  },
  reply: {
    fontFamily: type.monoFont,
  },
  file: {
    margin: 0,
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
      {blocks.map((block) => {
        switch (block.kind) {
          case 'user':
            return (
              <li key={block.id} data-testid="user-message" {...stylex.props(styles.user)}>
                {block.text ? <p {...stylex.props(styles.text)}>{block.text}</p> : null}
                {block.files.map((name, index) => (
                  <p key={`${index}-${name}`} data-testid="user-attachment" {...stylex.props(styles.file)}>
                    {name}
                  </p>
                ))}
              </li>
            )
          case 'assistant-text':
            return (
              <li key={block.id} data-testid="assistant-message" {...stylex.props(styles.assistant)}>
                <p data-testid="assistant-text" {...stylex.props(styles.text, styles.reply)}>
                  {block.text}
                </p>
              </li>
            )
          case 'tool-group':
            return <ToolTrace key={block.id} block={block} pending={streaming && block === last} />
        }
      })}
    </ol>
  )
}
