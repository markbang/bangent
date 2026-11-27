import { Button } from '@bangent/ui'
import { space } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'

export type Session = { id: string; title: string }

export interface ConversationListProps {
  sessions: readonly Session[]
  activeId: string
  onSelect: (id: string) => void
  onNew: () => void
}

const styles = stylex.create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: space.sm,
    minWidth: 0,
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    margin: 0,
    padding: 0,
    listStyle: 'none',
    minWidth: 0,
  },
  title: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
})

export function ConversationList({ sessions, activeId, onSelect, onNew }: ConversationListProps) {
  return (
    <div data-testid="conversation-list" {...stylex.props(styles.root)}>
      <Button block variant="quiet" data-testid="new-chat" onClick={onNew}>
        New chat
      </Button>
      <ul {...stylex.props(styles.list)}>
        {sessions.map((session) => (
          <li key={session.id}>
            <Button
              block
              variant="quiet"
              aria-current={session.id === activeId ? 'page' : undefined}
              onClick={() => onSelect(session.id)}
            >
              <span {...stylex.props(styles.title)}>{session.title}</span>
            </Button>
          </li>
        ))}
      </ul>
    </div>
  )
}
