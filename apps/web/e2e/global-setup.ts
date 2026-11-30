import { request } from '@playwright/test'
import { e2eOwner, ownerState } from './owner'

/** Sets up the owner account on the fresh e2e database and saves its signed-in cookies for every test. */
export default async function globalSetup(): Promise<void> {
  const base = 'http://127.0.0.1:3100'
  const api = await request.newContext({ baseURL: base, extraHTTPHeaders: { origin: base } })
  const response = await api.post('/api/auth/setup', { data: e2eOwner })
  if (response.status() !== 201) {throw new Error(`e2e setup: POST /api/auth/setup answered ${response.status()}`)}
  await api.storageState({ path: ownerState })
  await api.dispose()
}
