import { agentCredentials } from '@bangent/internal/agent-link'
import { PlatformAccess } from '@bangent/internal/platform-access'
import { agentClient } from './agent-client'
import { createChatApp } from './app'
import { AuthService, parsePositiveMs } from './auth/auth'

export type ApiServer = { app: ReturnType<typeof createChatApp>; auth: AuthService; close(): Promise<void> }

export function authTimeouts(env: Record<string, string | undefined> = process.env): { idleMs?: number; absoluteMs?: number } {
  const idleMs = parsePositiveMs('BANGENT_SESSION_IDLE_MS', env.BANGENT_SESSION_IDLE_MS)
  const absoluteMs = parsePositiveMs('BANGENT_SESSION_ABSOLUTE_MS', env.BANGENT_SESSION_ABSOLUTE_MS)
  return { ...(idleMs !== undefined && { idleMs }), ...(absoluteMs !== undefined && { absoluteMs }) }
}

export function startApiServer(): ApiServer {
  const { authorization, platformKey } = agentCredentials()
  const agent = agentClient(process.env.BANGENT_AGENT_URL ?? 'http://127.0.0.1:3002', authorization)
  const access = new PlatformAccess(platformKey)
  const auth = new AuthService(authTimeouts())
  const app = createChatApp({ auth, access, agent })
  if (auth.setupRequired()) console.log('bangent: no account yet; the first visit to /setup creates the admin account and closes registration.')
  return { app, auth, async close() { auth.close() } }
}

export const isApi = (pathname: string) => pathname === '/api' || pathname.startsWith('/api/')
export { closeOnSignal } from '@bangent/internal/http'
