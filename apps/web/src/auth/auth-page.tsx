import { Button } from '@bangent/ui/button'
import { breakpoint, color, size, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { BrandMark } from '../brand-mark'
import { useI18n } from '../i18n/locale'
import { page } from '../page-styles'
import { retrySignOut } from './sign-out'
import type { SignOutState } from './sign-out'

const styles = create({
  main: {
    maxWidth: size.dialogWidth,
    paddingBlockStart: `calc(clamp(${space.x2l}, 10svh, ${space.x4l} * 2) + env(safe-area-inset-top))`,
    paddingBlockEnd: { default: `calc(${space.x4l} + env(safe-area-inset-bottom))`, [breakpoint.compact]: `calc(${space.x2l} + env(safe-area-inset-bottom))` },
  },
  title: {
    margin: 0,
    paddingTop: space.lg,
    paddingBottom: space.xl,
    textWrap: 'balance',
  },
  form: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.lg,
  },
  actions: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.md,
  },
  secondary: { borderColor: color.fieldEdge },
  submit: { marginTop: space.sm, paddingBlock: space.sm },
  error: {
    margin: 0,
    overflowWrap: 'anywhere',
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.bad,
  },
})

const signOutTitle = {
  changed: 'auth.changed',
  expired: 'auth.expired',
  unverified: 'auth.unverified',
  pending: 'auth.signingOut',
  uncertain: 'auth.uncertain',
} as const

export function SignOutPage({ state }: { state: SignOutState }) {
  const { t } = useI18n()
  const title = t(signOutTitle[state])
  return (
    <main {...props(page.column, styles.main)}>
      <BrandMark />
      <h1 aria-live="polite" {...props(page.title, styles.title)}>{title}</h1>
      {state !== 'pending' ? (
        <div {...props(styles.actions)}>
          {state === 'uncertain' ? <Button autoFocus variant="fill" onClick={retrySignOut}>{t('auth.retrySignOut')}</Button> : null}
          <Button autoFocus={state !== 'uncertain'} variant={state === 'uncertain' ? 'line' : 'fill'} style={state === 'uncertain' && styles.secondary}
            onClick={() => window.location.replace('/login?reauth=1')}>
            {t('auth.signInAgain')}
          </Button>
        </div>
      ) : null}
    </main>
  )
}

/** The quiet page login and setup share: the mark, one title, the fields, one action and the server's error. */
export function AuthPage({ title, action, testId, onSubmit, ready = true, children }: { title: string; action: string; testId: string; onSubmit: (signal: AbortSignal) => Promise<void>; ready?: boolean; children: ReactNode }) {
  const active = useRef<AbortController | undefined>(undefined)
  useEffect(() => {
    const cancel = () => active.current?.abort()
    window.addEventListener('pagehide', cancel)
    return () => {
      window.removeEventListener('pagehide', cancel)
      cancel()
    }
  }, [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!ready || active.current) {return}
    active.current = new AbortController()
    setBusy(true)
    setError(undefined)
    onSubmit(active.current.signal)
      .catch((error_: unknown) => {
        active.current = undefined
        setBusy(false)
        setError(error_ instanceof Error ? error_.message : String(error_))
      })
  }

  return (
    <main data-testid={testId} {...props(page.column, styles.main)}>
      <BrandMark />
      <h1 {...props(page.title, styles.title)}>{title}</h1>
      <form method="post" onSubmit={submit} {...props(styles.form)}>
        {children}
        <Button type="submit" variant="fill" style={styles.submit} data-testid={`${testId}-submit`} disabled={!ready || busy} aria-busy={busy}>
          {action}
        </Button>
        {error === undefined ? null : (
          <p role="alert" data-testid={`${testId}-error`} {...props(styles.error)}>
            {error}
          </p>
        )}
      </form>
    </main>
  )
}
