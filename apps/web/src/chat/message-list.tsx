import { space, type } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'
import { isToolUIPart, type UIMessage } from 'ai'
import { ToolBlock } from './tool-block'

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
    textAlign: 'end',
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
})

function UserMessage({ message }: { message: UIMessage }) {
  const text = message.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n')
  return (
    <li data-testid="user-message" {...stylex.props(styles.user)}>
      <p {...stylex.props(styles.text)}>{text}</p>
    </li>
  )
}

function AssistantMessage({ message }: { message: UIMessage }) {
  return (
    <li data-testid="assistant-message" {...stylex.props(styles.assistant)}>
      {message.parts.map((part, index) => {
        if (part.type === 'text') {
          return (
            <p key={index} data-testid="assistant-text" {...stylex.props(styles.text)}>
              {part.text}
            </p>
          )
        }
        if (isToolUIPart(part)) return <ToolBlock key={part.toolCallId} part={part} />
        return null
      })}
    </li>
  )
}

export function MessageList({ messages }: { messages: readonly UIMessage[] }) {
  return (
    <ol data-testid="message-list" aria-live="polite" {...stylex.props(styles.list)}>
      {messages.map((message) =>
        message.role === 'user' ? (
          <UserMessage key={message.id} message={message} />
        ) : message.role === 'assistant' ? (
          <AssistantMessage key={message.id} message={message} />
        ) : null,
      )}
    </ol>
  )
}
