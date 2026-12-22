import { TextInput } from '@bangent/ui'
import { createFileRoute } from '@tanstack/react-router'
import { useState, useEffect } from 'react'
import { setup } from '../auth/auth-client'
import { AuthPage } from '../auth/auth-page'
import { useI18n } from '../i18n/locale'

export const Route = createFileRoute('/setup')({
  head: () => ({ meta: [{ title: 'Set up · bangent' }] }),
  component: SetupPage,
})

function SetupPage() {
  const { t } = useI18n()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  useEffect(() => { document.title = `${t('auth.setUp')} · bangent` }, [t])
  return (
    <AuthPage
      title={t('auth.setUp')}
      action={t('auth.createAccount')}
      testId="setup"
      onSubmit={async signal => {
        await setup(email, password, signal)
        signal.throwIfAborted()
        window.location.replace('/')
      }}
    >
      <TextInput label={t('common.email')} type="email" name="email" autoComplete="username" testId="setup-email" required autoFocus value={email} onChange={(event) => setEmail(event.target.value)} />
      <TextInput label={t('common.password')} type="password" name="password" autoComplete="new-password" testId="setup-password" required value={password} onChange={(event) => setPassword(event.target.value)} />
    </AuthPage>
  )
}
