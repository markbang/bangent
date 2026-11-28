import { Button, Disclosure } from '@bangent/ui'
import { color, space, type } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'
import { useEffect, useState } from 'react'
import { applyChanges, type Change, discardChanges, getChanges } from './changes-client'

const styles = stylex.create({
  root: {
    minWidth: 0,
    paddingBlockStart: space.sm,
  },
  trigger: {
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink2,
  },
  attention: {
    color: color.bad,
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    maxHeight: '24dvh',
    overflowY: 'auto',
    overscrollBehaviorY: 'contain',
    margin: 0,
    paddingBlock: space.xs,
    paddingInline: 0,
    listStyle: 'none',
  },
  row: {
    display: 'flex',
    gap: space.sm,
    minWidth: 0,
    fontFamily: type.monoFont,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink2,
  },
  mark: {
    flexShrink: 0,
    width: '1ch',
  },
  path: {
    minWidth: 0,
    overflowWrap: 'anywhere',
  },
  actions: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: space.sm,
    paddingBlock: space.sm,
  },
  error: {
    margin: 0,
    overflowWrap: 'anywhere',
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.bad,
  },
})

const marks: Record<Change['kind'], string> = { added: '+', modified: '~', deleted: '−' }

/**
 * The session's changes against the main folder, when it runs on a layer over it: the paths, then what to do with them. Where
 * main changed a path too, the choice is whose version stays. Reloads whenever the session goes idle.
 */
export function ChangesPanel({ sessionId, idle }: { sessionId: string; idle: boolean }) {
  const [changes, setChanges] = useState<Change[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)

  useEffect(() => {
    if (!idle) return
    let current = true
    setError(undefined)
    getChanges(sessionId).then(
      (loaded) => current && setChanges(loaded),
      (failure: unknown) => current && setError(failure instanceof Error ? failure.message : String(failure)),
    )
    return () => {
      current = false
    }
  }, [sessionId, idle])

  if (changes.length === 0 && error === undefined) return null
  const conflicts = changes.filter((change) => change.conflict).map((change) => change.path)

  const act = (action: () => Promise<Change[]>) => {
    setBusy(true)
    setError(undefined)
    action()
      .then(setChanges, (failure: unknown) => setError(failure instanceof Error ? failure.message : String(failure)))
      .finally(() => setBusy(false))
  }

  const label = `${changes.length} ${changes.length === 1 ? 'change' : 'changes'}`
  return (
    <section aria-label="Changes" data-testid="changes" {...stylex.props(styles.root)}>
      <Disclosure triggerTestId="changes-toggle" trigger={<span {...stylex.props(styles.trigger, conflicts.length > 0 && styles.attention)}>{label}</span>}>
        <ul {...stylex.props(styles.list)}>
          {changes.map((change) => (
            <li key={change.path} data-testid="change-row" aria-label={`${change.kind} ${change.path}${change.conflict ? ' (conflict)' : ''}`} {...stylex.props(styles.row, change.conflict && styles.attention)}>
              <span aria-hidden {...stylex.props(styles.mark)}>
                {marks[change.kind]}
              </span>
              <span {...stylex.props(styles.path)}>{change.dir ? `${change.path}/` : change.path}{change.conflict ? ' (conflict)' : ''}</span>
            </li>
          ))}
        </ul>
        <div {...stylex.props(styles.actions)}>
          {conflicts.length === 0 ? (
            <>
              <Button data-testid="apply-changes" variant="fill" disabled={busy || !idle} onClick={() => act(() => applyChanges(sessionId))}>
                Apply
              </Button>
              <Button data-testid="discard-changes" variant="quiet" disabled={busy || !idle} onClick={() => act(() => discardChanges(sessionId))}>
                Discard
              </Button>
            </>
          ) : (
            <>
              <Button data-testid="keep-mine" variant="fill" disabled={busy || !idle} onClick={() => act(() => applyChanges(sessionId, { overwrite: true }))}>
                Keep mine
              </Button>
              <Button data-testid="keep-main" variant="quiet" disabled={busy || !idle} onClick={() => act(() => discardChanges(sessionId, conflicts))}>
                Keep main’s
              </Button>
            </>
          )}
        </div>
        {error === undefined ? null : (
          <p role="alert" {...stylex.props(styles.error)}>
            {error}
          </p>
        )}
      </Disclosure>
    </section>
  )
}
