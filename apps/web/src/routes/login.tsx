import { TextInput } from '@bangent/ui'
import { createFileRoute } from '@tanstack/react-router'
import { useState, useEffect, useLayoutEffect } from 'react'
import { lockForConflict } from '../api-fetch'
import { login, prepareLogin } from '../auth/auth-client'
import { AuthPage } from '../auth/auth-page'
import { finishSignOut, reachedLogin } from '../auth/sign-out'
import { useI18n } from '../i18n/locale'

export const Route = createFileRoute('/login')({
  head: () => ({ meta: [{ title: 'Sign in · bangent' }] }),
  component: LoginPage,
})

function LoginPage() {
  const { t } = useI18n()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [ready, setReady] = useState(false)
  useLayoutEffect(() => {
    reachedLogin()
    const request = new AbortController()
    void prepareLogin(request.signal).then(() => {
      if (!request.signal.aborted) {setReady(true)}
    }, () => {if (!request.signal.aborted) {lockForConflict()}})
    return () => request.abort()
  }, [])
  useEffect(() => { document.title = `${t('auth.signIn')} · bangent` }, [t])
  return (
    <AuthPage
      title={t('auth.signIn')}
      action={t('auth.signIn')}
      testId="login"
      ready={ready}
      onSubmit={async signal => {
        const target = await login(email, password, signal)
        signal.throwIfAborted()
        window.location.replace(finishSignOut() ? '/' : target)
      }}
    >
      <TextInput label={t('common.email')} type="email" name="email" autoComplete="username" testId="login-email" required autoFocus value={email} onChange={(event) => setEmail(event.target.value)} />
      <TextInput label={t('common.password')} type="password" name="password" autoComplete="current-password" testId="login-password" required value={password} onChange={(event) => setPassword(event.target.value)} />
    </AuthPage>
  )
}
