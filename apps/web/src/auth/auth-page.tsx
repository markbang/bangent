import { Button } from '@bangent/ui/button'
import { breakpoint, color, size, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { BrandMark } from '../brand-mark'
import { useI18n } from '../i18n/locale'
import { page } from '../page-styles'
import { retrySignOut } from './sign-out'
import type { SignOutState } from './sign-out'

const styles = create({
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

export function SignOutPage({ state }: { state: SignOutState }) {
  const { t } = useI18n()
  const title = state === 'changed' ? t('auth.changed') : state === 'pending' ? t('auth.signingOut') : t('auth.uncertain')
  return (
    <main {...props(page.column, styles.main)}>
      <BrandMark />
      <h1 aria-live="polite" {...props(page.title, styles.title)}>{title}</h1>
      {state === 'uncertain' ? <Button autoFocus variant="fill" onClick={retrySignOut}>{t('auth.retrySignOut')}</Button> : null}
    </main>
  )
}

/** The quiet page login and setup share: the mark, one title, the fields, one action and the server's error. */
export function AuthPage({ title, action, testId, onSubmit, children }: { title: string; action: string; testId: string; onSubmit: () => Promise<void>; children: ReactNode }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(undefined)
    onSubmit()
      .catch((error_: unknown) => setError(error_ instanceof Error ? error_.message : String(error_)))
      .finally(() => setBusy(false))
  }

  return (
    <main data-testid={testId} {...props(page.column, styles.main)}>
      <BrandMark />
      <h1 {...props(page.title, styles.title)}>{title}</h1>
      <form method="post" onSubmit={submit} {...props(styles.form)}>
        {children}
        <div {...props(styles.actions)}>
          <Button type="submit" variant="fill" data-testid={`${testId}-submit`} disabled={busy}>
            {action}
          </Button>
        </div>
        {error === undefined ? null : (
          <p role="alert" data-testid={`${testId}-error`} {...props(styles.error)}>
            {error}
          </p>
        )}
      </form>
    </main>
  )
}
