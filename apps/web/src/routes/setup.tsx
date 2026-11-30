import { TextInput } from '@bangent/ui'
import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
import { setup } from '../auth/auth-client'
import { AuthPage } from '../auth/auth-page'

export const Route = createFileRoute('/setup')({
  head: () => ({ meta: [{ title: 'Set up · bangent' }] }),
  component: SetupPage,
})

function SetupPage() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  return (
    <AuthPage
      title="Set up bangent"
      action="Create account"
      testId="setup"
      onSubmit={async () => {
        await setup(email, password)
        window.location.replace('/')
      }}
    >
      <TextInput label="Email" type="email" name="email" autoComplete="username" testId="setup-email" required autoFocus value={email} onChange={(event) => setEmail(event.target.value)} />
      <TextInput label="Password" type="password" name="password" autoComplete="new-password" testId="setup-password" required value={password} onChange={(event) => setPassword(event.target.value)} />
    </AuthPage>
  )
}
