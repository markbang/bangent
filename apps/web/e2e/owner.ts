import { join } from 'node:path'

export const e2eDatabase = '/tmp/bangent-chat-ui/bangent.sqlite'
export const e2eOwner = { email: 'owner@example.test', password: 'e2e-owner-password' }
export const ownerState = join(import.meta.dirname, '..', '..', '..', 'test-results', 'owner-state.json')
