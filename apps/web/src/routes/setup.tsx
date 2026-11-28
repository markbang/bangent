import { TextInput } from '@bangent/ui'
import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
import { setup } from '../auth/auth-client'
import { AuthPage } from '../auth/auth-page'

export const Route = createFileRoute('/setup')({ component: SetupPage })

function SetupPage() {
  const [token, setToken] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  return (
    <AuthPage
      title="Set up bangent"
      action="Create account"
      testId="setup"
      onSubmit={async () => {
        await setup(token, email, password)
        window.location.replace('/')
      }}
    >
      <TextInput label="Setup token" type="password" name="token" autoComplete="off" testId="setup-token" required autoFocus value={token} onChange={(event) => setToken(event.target.value.trim())} />
      <TextInput label="Email" type="email" name="email" autoComplete="username" testId="setup-email" required value={email} onChange={(event) => setEmail(event.target.value)} />
      <TextInput label="Password" type="password" name="password" autoComplete="new-password" testId="setup-password" required value={password} onChange={(event) => setPassword(event.target.value)} />
    </AuthPage>
  )
}
