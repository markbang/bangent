import { expect, test } from 'bun:test'
import type { SessionListEntry } from '@bangent/sdk'
import { recentSessionLimit, recentSessionsForProject } from '../src/chat/recent-sessions-model'

const session = (id: string, project: string, updatedAt: number, extra: Partial<SessionListEntry> = {}): SessionListEntry => ({
  id,
  title: id,
  project,
  hasMessages: true,
  running: false,
  updatedAt,
  ...extra,
})

test('recent project sessions keep only non-archived work in the selected project', () => {
  const sessions = [
    session('newest', 'desk', 4),
    session('other project', 'elsewhere', 3),
    session('archived', 'desk', 2, { archived: true }),
    session('empty', 'desk', 1, { hasMessages: false }),
  ]

  expect(recentSessionsForProject(sessions, 'desk').map(({ id }) => id)).toEqual(['newest'])
})

test('recent project sessions do not expose more than the entry-screen limit', () => {
  const sessions = Array.from({ length: recentSessionLimit + 2 }, (_, index) => session(`chat-${index}`, 'desk', index))
  expect(recentSessionsForProject(sessions, 'desk')).toHaveLength(recentSessionLimit)
})
