import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { boot, cleanup, follow, projectsOf, settled, tempBase } from './helpers';
import type { Booted } from './helpers';

const servers: Array<Booted> = []
const platformOf = (base: string) => join(projectsOf(base), 'platform')

afterEach(async () => {
  for (const server of servers.splice(0)) {await server.close()}
  cleanup()
})

describe('the platform project', () => {
  test('is created by default, listed like any project, and the agent can edit it', async () => {
    const base = tempBase()
    const server = await boot(base, { agentDir: null })
    servers.push(server)

    expect(server.pi.agentDir).toBe(platformOf(base))
    expect(existsSync(join(platformOf(base), 'AGENTS.md'))).toBe(true)
    expect(existsSync(join(platformOf(base), 'README.md'))).toBe(true)
    expect(server.pi.projects.list().map((project) => project.id)).toContain('platform')

    const id = await server.session('platform')
    const snapshot = await server.snapshot(id)
    expect(snapshot.session).toMatchObject({ project: 'platform', cwd: platformOf(base) })
    await server.prompt(id, "Write a note. [[write: notes.md|from the platform project]]")
    await follow(server, id, settled, { from: snapshot })
    expect(readFileSync(join(platformOf(base), 'notes.md'), 'utf8')).toBe('from the platform project')
  }, 30_000)
})
