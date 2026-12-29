import type { SessionListEntry as Session } from '@bangent/sdk'
import { Button, Icon, Spinner } from '@bangent/ui'
import { breakpoint, color, motion, size, space, type } from '@bangent/ui/tokens.stylex'
import { create, props, when } from '@stylexjs/stylex'
import { useI18n } from '../i18n/locale'
import { sessionStatus } from './session-attention'
import { sessionTimePresentation, useSessionNow } from './session-time'
import { sessionLabel } from './conversation-list'
import { recentSessionsForProject } from './recent-sessions-model'

const styles = create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.sm,
    minWidth: 0,
    paddingBlock: space.lg,
  },
  heading: {
    margin: 0,
    color: color.ink2,
    fontSize: type.controlSize,
    lineHeight: type.controlLineHeight,
    fontWeight: type.controlWeight,
  },
  list: {
    margin: 0,
    marginInline: `calc(-1 * ${space.sm})`,
    padding: 0,
    listStyle: 'none',
  },
  row: {
    gap: { default: space.md, [breakpoint.compact]: space.sm },
    minHeight: size.touchTarget,
    paddingInline: space.sm,
    paddingBlock: space.sm,
    borderWidth: 0,
    color: color.ink,
    fontSize: type.bodySize,
    lineHeight: type.bodyLineHeight,
    fontWeight: 'normal',
    backgroundColor: { default: 'transparent', ':focus-visible': color.surface2, ':hover': color.surface2, ':active': color.surfacePressed },
    transitionProperty: 'background-color',
    transitionDuration: { default: motion.fast, ':active': '0s', '@media (prefers-reduced-motion: reduce)': '0s' },
    transitionTimingFunction: motion.ease,
  },
  resume: {
    flexShrink: 0,
    color: { default: color.ink3, [when.ancestor(':hover')]: color.ink, [when.ancestor(':focus-visible')]: color.ink },
  },
  title: {
    flexGrow: 1,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  meta: {
    display: 'inline-flex',
    alignItems: 'center',
    flexShrink: 0,
    gap: size.iconGap,
    maxWidth: '45%',
    overflowWrap: 'anywhere',
    whiteSpace: 'normal',
    color: color.ink2,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    fontWeight: type.controlWeight,
  },
  time: { fontFamily: type.monoFont, fontWeight: 'normal' },
  dot: { flexShrink: 0, backgroundColor: color.iris, width: size.dot, height: size.dot, borderRadius: '50%' },
  waiting: { backgroundColor: color.ember },
  failure: { color: color.bad },
})

type Props = {
  project: string
  sessions: ReadonlyArray<Session>
  onSelect: (session: Session) => void
}

export function RecentSessions({ project, sessions, onSelect }: Props) {
  const { t, locale } = useI18n()
  const now = useSessionNow()
  const recent = recentSessionsForProject(sessions, project)
  if (recent.length === 0) {return null}
  return (
    <section data-testid="recent-sessions" aria-label={t('nav.recentWork')} {...props(styles.root)}>
      <h2 {...props(styles.heading)}>{t('nav.recentWork')}</h2>
      <ul role="list" {...props(styles.list)}>
        {recent.map((session) => {
          const status = sessionStatus(session)
          const title = sessionLabel(session.title, session.hasMessages, t)
          const statusText = status ? t(`nav.${status}`) : undefined
          const time = status ? undefined : sessionTimePresentation(session.updatedAt, now, t, locale)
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
                <span {...props(styles.resume)}><Icon name="arrow-up-right" tone="inherit" /></span>
                <span data-testid="recent-session-title" {...props(styles.title)}>{title}</span>
                {statusText ? (
                  <span {...props(styles.meta, status === 'error' && styles.failure)}>
                    {status === 'running' ? <Spinner label={statusText} /> : status === 'error' ? <Icon name="x" tone="inherit" /> : (
                      <span {...props(styles.dot, status === 'waiting' && styles.waiting)} />
                    )}
                    {statusText}
                  </span>
                ) : <span title={time?.title} {...props(styles.meta, styles.time)}>{time?.label}</span>}
              </Button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
