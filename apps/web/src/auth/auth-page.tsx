import { Button } from '@bangent/ui'
import { breakpoint, color, size, space, type } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'
import { useState, type FormEvent, type ReactNode } from 'react'
import { BrandMark } from '../brand-mark'
import { page } from '../page-styles'

const styles = stylex.create({
  main: {
    maxWidth: size.dialogWidth,
    paddingBlockStart: { default: `calc(${space.x4l} + env(safe-area-inset-top))`, [breakpoint.compact]: `calc(${space.x2l} + env(safe-area-inset-top))` },
    paddingBlockEnd: { default: `calc(${space.x4l} + env(safe-area-inset-bottom))`, [breakpoint.compact]: `calc(${space.x2l} + env(safe-area-inset-bottom))` },
  },
  title: {
    margin: 0,
    paddingTop: space.xl,
    paddingBottom: space.x2l,
  },
  form: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.lg,
  },
  actions: {
    paddingTop: space.md,
  },
  error: {
    margin: 0,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.bad,
  },
})

/** The quiet page login and setup share: the mark, one title, the fields, one action and the server's error. */
export function AuthPage({ title, action, testId, onSubmit, children }: { title: string; action: string; testId: string; onSubmit: () => Promise<void>; children: ReactNode }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(undefined)
    onSubmit()
      .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : String(caught)))
      .finally(() => setBusy(false))
  }

  return (
    <main data-testid={testId} {...stylex.props(page.column, styles.main)}>
      <BrandMark />
      <h1 {...stylex.props(page.title, styles.title)}>{title}</h1>
      <form method="post" onSubmit={submit} {...stylex.props(styles.form)}>
        {children}
        <div {...stylex.props(styles.actions)}>
          <Button type="submit" variant="fill" data-testid={`${testId}-submit`} disabled={busy}>
            {action}
          </Button>
        </div>
        {error === undefined ? null : (
          <p role="alert" data-testid={`${testId}-error`} {...stylex.props(styles.error)}>
            {error}
          </p>
        )}
      </form>
    </main>
  )
}
