import { constantTimeEqual } from '@bangent/protocol'

export const ownerHeader = 'x-bangent-owner'

const bytes = (value: string) => new TextEncoder().encode(value)

export function agentCredentials(env = process.env) {
  const token = env.BANGENT_AGENT_TOKEN ?? ''
  if (!/^[\u0021-\u007e]{32,}$/.test(token)) {throw new Error('Set BANGENT_AGENT_TOKEN to the same secret on server and agent (openssl rand -hex 32).')}
  const derive = (purpose: string) => new Bun.CryptoHasher('sha256', token).update(purpose).digest('base64url')
  return { authorization: `Bearer ${derive('server-to-agent')}`, platformKey: env.BANGENT_API_KEY || derive('agent-to-server') }
}

export function authorized(actual: string | undefined, expected: string): boolean {
  return constantTimeEqual(bytes(actual ?? ''), bytes(expected))
}
