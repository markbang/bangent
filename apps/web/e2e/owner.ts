import { join } from 'node:path'

export const e2eRoot = '/tmp/bangent-chat-ui'
export const e2eDatabase = join(e2eRoot, 'bangent.sqlite')
export const e2eWorkspace = join(e2eRoot, 'workspace')
export const e2eAgentDir = join(e2eRoot, 'agent')
export const e2eOwner = { email: 'owner@example.test', password: 'e2e-owner-password' }
export const ownerState = join(import.meta.dirname, '..', '..', '..', 'test-results', 'owner-state.json')
