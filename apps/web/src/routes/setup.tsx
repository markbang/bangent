import { ApiError, ownerMinPasswordLength } from '@bangent/sdk'
import { TextInput } from '@bangent/ui'
import { createFileRoute } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { setup, setupState } from '../auth/auth-client'
import { AuthPage } from '../auth/auth-page'
import { useI18n } from '../i18n/locale'

export const Route = createFileRoute('/setup')({
  head: () => ({ meta: [{ title: 'Set up · bangent' }] }),
  component: SetupPage,
})

function SetupPage() {
  const { t } = useI18n()
  const email = useRef<HTMLInputElement>(null)
  const password = useRef<HTMLInputElement>(null)
  const token = useRef<HTMLInputElement>(null)
  const [mode, setMode] = useState<'token' | 'open' | 'unavailable'>()
  const secured = mode === 'token'
  useEffect(() => { document.title = `${t('auth.setUp')} · bangent` }, [t])
  useEffect(() => {
    const request = new AbortController()
    void setupState(AbortSignal.any([request.signal, AbortSignal.timeout(10_000)])).then(state => {
      if (request.signal.aborted) {return}
      if (!state.setupRequired) {return window.location.replace('/login')}
      setMode(state.setupTokenRequired ? 'token' : 'open')
    }, () => {
      if (!request.signal.aborted) {setMode('unavailable')}
    })
    return () => request.abort()
  }, [])
  return (
    <AuthPage
      title={t('auth.setUp')}
      action={t('auth.createAccount')}
      testId="setup"
      ready={secured || mode === 'open'}
      unavailable={mode === 'unavailable' ? t('auth.setupUnavailable') : undefined}
      onSubmit={async signal => {
        if (!email.current || !password.current || (secured && !token.current)) {throw new Error(t('auth.setupUnavailable'))}
        try {
          await setup(email.current.value, password.current.value, signal, token.current?.value)
        } catch (error) {
          if (!secured) {throw error}
          const code = error instanceof ApiError ? error.code : undefined
          if (code === 'invalid-credentials') {throw new Error(t('auth.invalidToken'), { cause: error })}
          if (code === 'invalid-setup') {throw new Error(t('auth.invalidSetup'), { cause: error })}
          if (code === 'setup-complete') {throw new Error(t('auth.setupComplete'), { cause: error })}
          if (code === 'rate-limited') {throw new Error(t('auth.setupLimited'), { cause: error })}
          throw new Error(t('auth.setupUnavailable'), { cause: error })
        }
        signal.throwIfAborted()
        if (token.current) {token.current.value = ''}
        window.location.replace('/')
      }}
    >
      <TextInput label={t('common.email')} type="email" name="email" autoComplete="username" testId="setup-email" required autoFocus inputRef={email} />
      <TextInput label={secured ? t('auth.ownerPassword', { min: ownerMinPasswordLength }) : t('common.password')}
        type="password" name="password" autoComplete="new-password" testId="setup-password" required inputRef={password}
        minLength={secured ? ownerMinPasswordLength : undefined} maxLength={secured ? 1024 : undefined} />
      {secured ? <TextInput label={t('auth.setupToken')} type="password" autoComplete="one-time-code" testId="setup-token" required inputRef={token} /> : null}
    </AuthPage>
  )
}
