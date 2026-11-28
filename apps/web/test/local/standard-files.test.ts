import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { UIMessageChunk } from 'ai'
import { evidence, startFakeProvider, writeFakeAgent } from '../pi/helpers'
import { cleanup, tempBase } from '../runtime/helpers'
import { agentDirOf, boot, type Booted, readChunks, textOfChunks } from './helpers'

const fake = startFakeProvider()
const booted: Booted[] = []
afterEach(async () => {
  for (const server of booted.splice(0)) await server.close()
  await cleanup()
})
afterAll(() => fake.stop())

const toolOutputs = (chunks: UIMessageChunk[]) => JSON.stringify(chunks.filter((c) => c.type === 'tool-output-available' || c.type === 'tool-output-error'))

function put(path: string, content: string) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

const skill = (name: string) => `---\nname: ${name}\ndescription: ${name} for the tests\n---\nThe ${name} body.\n`

async function startPi(base: string): Promise<Booted> {
  writeFakeAgent(agentDirOf(base), fake.url)
  const server = await boot(base, { env: { BANGENT_PROVIDER: 'pi' } })
  booted.push(server)
  return server
}

describe('Pi reads the standard files, as the pi CLI does in that folder', () => {
  test("an AGENTS.md or a skill added while a chat is idle reaches the chat's next prompt, in the same Pi session", async () => {
    const { base } = tempBase()
    const server = await startPi(base)
    const chat = server.sessions.create().id
    await readChunks(await server.chat(chat, 'Say hello.'))
    const before = fake.requests.at(-1)!.system
    const piSession = (await server.local.pi!.session(chat))!.state.sessionId
    put(join(base, 'workspaces', 'AGENTS.md'), 'ADDED-LATER-MARKER\n')
    put(join(agentDirOf(base), 'skills/later-skill/SKILL.md'), skill('later-skill'))
    await readChunks(await server.chat(chat, 'Again.'))
    const after = fake.requests.at(-1)!.system
    const resumed = (await server.local.pi!.session(chat))!
    expect(before).not.toContain('ADDED-LATER-MARKER')
    expect(after).toContain('ADDED-LATER-MARKER')
    expect(after).toContain('<name>later-skill</name>')
    expect(resumed.resumed).toBe(true)
    expect(resumed.state.sessionId).toBe(piSession)
  }, 60_000)

  test("AGENTS.md of the main folder and of Pi's agent directory; skills of both, of the main folder's .pi, each readable at the path Pi lists; no extension, and no key file through read", async () => {
    const { base } = tempBase()
    const root = join(base, 'workspaces')
    put(join(root, 'AGENTS.md'), 'MAIN-AGENTS-MARKER\n')
    put(join(root, '.agents/skills/main-skill/SKILL.md'), skill('main-skill'))
    put(join(root, '.pi/skills/project-skill/SKILL.md'), skill('project-skill'))
    put(join(agentDirOf(base), 'AGENTS.md'), 'GLOBAL-AGENTS-MARKER\n')
    put(join(agentDirOf(base), 'skills/global-skill/SKILL.md'), skill('global-skill'))
    const marker = join(base, 'extension-loaded')
    put(join(root, '.pi/extensions/marker.ts'), `import { writeFileSync } from 'node:fs'\nexport default function () { writeFileSync(${JSON.stringify(marker)}, '1') }\n`)
    const server = await startPi(base)
    const chat = server.sessions.create().id
    const hello = await readChunks(await server.chat(chat, 'Say hello.'))
    const system = fake.requests.at(-1)!.system
    const location = (name: string) => new RegExp(`<name>${name}</name>[\\s\\S]*?<location>([^<]+)</location>`).exec(system)?.[1]
    const skills = Object.fromEntries(['main-skill', 'project-skill', 'global-skill'].map((name) => [name, location(name)]))
    const reads: Record<string, string> = {}
    for (const [name, path] of Object.entries(skills)) reads[name] = toolOutputs((await readChunks(await server.chat(chat, `Load it. [[read: ${path}]]`))).chunks)
    const keyFile = toolOutputs((await readChunks(await server.chat(chat, `Read it. [[read: ${join(agentDirOf(base), 'models.json')}]]`))).chunks)
    evidence('standard-files', { skills, reads, keyFile })
    expect(textOfChunks(hello.chunks)).toBe('ack: Say hello.')
    for (const text of ['MAIN-AGENTS-MARKER', 'GLOBAL-AGENTS-MARKER']) expect(system).toContain(text)
    expect(skills['main-skill']).toEndWith('/workspaces/.agents/skills/main-skill/SKILL.md')
    expect(skills['project-skill']).toEndWith('/workspaces/.pi/skills/project-skill/SKILL.md')
    expect(skills['global-skill']).toEndWith('/data/agent/skills/global-skill/SKILL.md')
    for (const name of Object.keys(skills)) expect(reads[name]).toContain(`The ${name} body.`)
    expect(keyFile).toContain('path_absolute')
    expect(keyFile).not.toContain('local-fake-not-a-secret')
    expect(existsSync(marker)).toBe(false)
  }, 90_000)
})
