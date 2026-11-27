import { Button } from '@bangent/ui'
import { color, space, type } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'

export type Session = { id: string; title: string }
export type SandboxState = 'running' | 'paused' | 'destroyed'

export interface ConversationListProps {
  sessions: readonly Session[]
  activeId: string
  onSelect: (id: string) => void
  onNew: () => void
  sandboxState: SandboxState
  onPauseSandbox: () => void
  onDestroySandbox: () => void
}

const sandboxLabel: Record<SandboxState, string> = { running: 'Running', paused: 'Paused', destroyed: 'Destroyed' }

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
  sandbox: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.xs,
    minWidth: 0,
    marginTop: space.lg,
  },
  heading: {
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: space.md,
    margin: 0,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    fontWeight: type.controlWeight,
    color: color.ink3,
  },
  state: {
    fontWeight: 'normal',
  },
  actions: {
    display: 'flex',
    gap: space.lg,
  },
})

export function ConversationList({
  sessions,
  activeId,
  onSelect,
  onNew,
  sandboxState,
  onPauseSandbox,
  onDestroySandbox,
}: ConversationListProps) {
  const destroyed = sandboxState === 'destroyed'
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
              data-testid="session-row"
              aria-current={session.id === activeId ? 'page' : undefined}
              onClick={() => onSelect(session.id)}
            >
              <span {...stylex.props(styles.title)}>{session.title}</span>
            </Button>
          </li>
        ))}
      </ul>
      <section aria-label="Sandbox" {...stylex.props(styles.sandbox)}>
        <h3 {...stylex.props(styles.heading)}>
          Sandbox
          <span data-testid="sandbox-state" {...stylex.props(styles.state)}>
            {sandboxLabel[sandboxState]}
          </span>
        </h3>
        <div {...stylex.props(styles.actions)}>
          <Button variant="quiet" data-testid="pause-sandbox" disabled={sandboxState !== 'running'} onClick={onPauseSandbox}>
            Pause
          </Button>
          <Button variant="quiet" data-testid="destroy-sandbox" disabled={destroyed} onClick={onDestroySandbox}>
            Destroy
          </Button>
        </div>
      </section>
    </div>
  )
}
