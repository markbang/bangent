import { createHmac, timingSafeEqual } from 'node:crypto'

export const ownerHeader = 'x-bangent-owner'

export function agentCredentials(env = process.env) {
  const token = env.BANGENT_AGENT_TOKEN ?? ''
  if (!/^[\u0021-\u007e]{32,}$/.test(token)) {throw new Error('Set BANGENT_AGENT_TOKEN to the same secret on server and agent (openssl rand -hex 32).')}
  const derive = (purpose: string) => createHmac('sha256', token).update(purpose).digest('base64url')
  return { authorization: `Bearer ${derive('server-to-agent')}`, platformKey: env.BANGENT_API_KEY || derive('agent-to-server') }
}

export function authorized(actual: string | undefined, expected: string): boolean {
  const a = Buffer.from(actual ?? '')
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}
