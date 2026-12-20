import type { SessionListEntry as Session } from '@bangent/sdk'
import { Button, Spinner } from '@bangent/ui'
import { breakpoint, color, pointer, size, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useI18n } from '../i18n/locale'
import { sessionStatus } from './session-attention'
import { sessionLabel } from './conversation-list'
import { recentSessionsForProject } from './recent-sessions-model'

const styles = create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.xs,
    minWidth: 0,
    marginBlockEnd: space.lg,
  },
  heading: {
    margin: 0,
    color: color.ink3,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.xs,
    margin: 0,
    padding: 0,
    listStyle: 'none',
    minWidth: 0,
  },
  row: {
    display: 'flex',
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    minWidth: 0,
    minHeight: { default: size.control, [breakpoint.stack]: size.touchTarget, [pointer.coarse]: size.touchTarget },
    paddingInline: 0,
    paddingBlock: space.xs,
    color: color.ink,
  },
  title: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    textAlign: 'start',
  },
  meta: {
    flexShrink: 0,
    minWidth: 0,
    color: color.iris,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    whiteSpace: 'nowrap',
  },
  failure: {
    color: color.bad,
  },
})

type Props = {
  project: string
  sessions: ReadonlyArray<Session>
  onSelect: (session: Session) => void
}

export function RecentSessions({ project, sessions, onSelect }: Props) {
  const { t } = useI18n()
  const recent = recentSessionsForProject(sessions, project)
  if (recent.length === 0) {return null}
  return (
    <section data-testid="recent-sessions" aria-label={t('nav.recentWork')} {...props(styles.root)}>
      <h2 {...props(styles.heading)}>{t('nav.recentWork')}</h2>
      <ul {...props(styles.list)}>
        {recent.map((session) => {
          const status = sessionStatus(session)
          const title = sessionLabel(session.title, session.hasMessages, t)
          const statusText = status === 'running' ? t('nav.running') : status ? t(`nav.${status}`) : undefined
          return (
            <li key={session.id}>
              <Button
                block
                variant="quiet"
                data-testid="recent-session-row"
                aria-label={statusText ? t('nav.openSessionNamedStatus', { title, status: statusText }) : t('nav.openSessionNamed', { title })}
                title={title}
                style={styles.row}
                onClick={() => onSelect(session)}
              >
                <span data-testid="recent-session-title" {...props(styles.title)}>{title}</span>
                {statusText ? (
                  <span {...props(styles.meta, status === 'error' && styles.failure)}>
                    {status === 'running' ? <Spinner label={statusText} /> : statusText}
                  </span>
                ) : null}
              </Button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
