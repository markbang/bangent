import { TextInput } from '@bangent/ui'
import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
import { login, nextPath } from '../auth/auth-client'
import { AuthPage } from '../auth/auth-page'

export const Route = createFileRoute('/login')({
  head: () => ({ meta: [{ title: 'Sign in · bangent' }] }),
  component: LoginPage,
})

function LoginPage() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  return (
    <AuthPage
      title="Sign in"
      action="Sign in"
      testId="login"
      onSubmit={async () => {
        await login(email, password)
        window.location.replace(nextPath(window.location.search))
      }}
    >
      <TextInput label="Email" type="email" name="email" autoComplete="username" testId="login-email" required autoFocus value={email} onChange={(event) => setEmail(event.target.value)} />
      <TextInput label="Password" type="password" name="password" autoComplete="current-password" testId="login-password" required value={password} onChange={(event) => setPassword(event.target.value)} />
    </AuthPage>
  )
}
