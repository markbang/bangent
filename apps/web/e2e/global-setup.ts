import { spawnSync } from 'node:child_process'
import { request } from '@playwright/test'
import { e2eDatabase, e2eOwner, ownerState } from './owner'

/** Sets up the owner account on the fresh e2e database and saves its signed-in cookies for every test. */
export default async function globalSetup(): Promise<void> {
  const rotated = spawnSync('bun', ['apps/web/server/auth/setup-token.ts'], { env: { ...process.env, BANGENT_DB: e2eDatabase }, encoding: 'utf8' })
  const token = /^bangent setup token: (\S+)$/m.exec(rotated.stdout)?.[1]
  if (token === undefined) throw new Error(`e2e setup: no setup token for ${e2eDatabase}: ${rotated.stderr}`)
  const base = 'http://127.0.0.1:3100'
  const api = await request.newContext({ baseURL: base, extraHTTPHeaders: { origin: base } })
  const response = await api.post('/api/auth/setup', { data: { token, ...e2eOwner } })
  if (response.status() !== 201) throw new Error(`e2e setup: POST /api/auth/setup answered ${response.status()}`)
  await api.storageState({ path: ownerState })
  await api.dispose()
}
