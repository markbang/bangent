import type { SessionListEntry as Session } from '@bangent/sdk'
import { Button, Icon, Spinner } from '@bangent/ui'
import { breakpoint, color, pointer, size, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useI18n } from '../i18n/locale'
import { sessionStatus } from './session-attention'
import { sessionLabel } from './conversation-list'
import { recentSessionsForProject } from './recent-sessions-model'
import { sessionTimePresentation, useSessionNow } from './session-time'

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
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: space.xs,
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
    display: 'flex',
    alignItems: 'center',
    gap: space.sm,
    minWidth: 0,
    color: color.ink3,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
  },
  status: {
    color: color.iris,
  },
  failure: {
    color: color.bad,
  },
  time: {
    marginInlineStart: 'auto',
    flexShrink: 0,
    fontVariantNumeric: 'tabular-nums',
  },
  live: { display: 'inline-flex', color: color.iris },
})

type Props = {
  project: string
  sessions: ReadonlyArray<Session>
  onSelect: (session: Session) => void
}

export function RecentSessions({ project, sessions, onSelect }: Props) {
  const { locale, t } = useI18n()
  const now = useSessionNow()
  const recent = recentSessionsForProject(sessions, project)
  if (recent.length === 0) {return null}
  return (
    <section data-testid="recent-sessions" aria-label={t('nav.recentWork')} {...props(styles.root)}>
      <h2 {...props(styles.heading)}>{t('nav.recentWork')}</h2>
      <ul {...props(styles.list)}>
        {recent.map((session) => {
          const status = sessionStatus(session)
          const time = sessionTimePresentation(session.updatedAt, now, t, locale)
          const title = sessionLabel(session.title, session.hasMessages, t)
          return (
            <li key={session.id}>
              <Button
                block
                variant="quiet"
                data-testid="recent-session-row"
                aria-label={t('nav.openSessionNamed', { title })}
                title={title}
                style={styles.row}
                onClick={() => onSelect(session)}
              >
                <span {...props(styles.title)}>{title}</span>
                {status || time.label ? (
                  <span {...props(styles.meta)}>
                    {status === 'running' ? <span {...props(styles.live)}><Spinner label={t('nav.running')} /></span> : status ? (
                      <span {...props(styles.status, status === 'error' && styles.failure)}>{t(`nav.${status}`)}</span>
                    ) : null}
                    {time.label ? <span title={time.title ?? undefined} {...props(styles.time)}>{time.label}</span> : null}
                    <Icon name="arrow-up-right" size={16} tone="muted" />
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
