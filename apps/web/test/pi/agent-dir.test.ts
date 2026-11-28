import { afterEach, describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { AgentDir, AgentFileError } from '../../server/pi'
import { cleanup, tempBase } from '../runtime/helpers'

afterEach(cleanup)

const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
const mode = (path: string) => statSync(path).mode & 0o777

describe("Pi's agent directory", () => {
  test('a key lands in its provider entry, owner-only, keeping every other field and provider', () => {
    const { base } = tempBase()
    const agent = new AgentDir(join(base, 'agent'))
    expect(mode(agent.path)).toBe(0o700)
    expect(agent.models()).toEqual({ providers: {} })

    agent.setApiKey('anthropic', 'test-not-a-key-0001')
    expect(read(agent.modelsPath)).toEqual({ $schema: 'https://pi.dev/schemas/models.schema.json', providers: { anthropic: { apiKey: 'test-not-a-key-0001' } } })
    expect(mode(agent.modelsPath)).toBe(0o600)

    const mine = { baseUrl: 'http://127.0.0.1:11434/v1', api: 'openai-completions', models: [{ id: 'qwen' }], compat: { supportsStore: false } }
    writeFileSync(agent.modelsPath, JSON.stringify({ providers: { mine, anthropic: { apiKey: 'old', baseUrl: 'https://proxy.example/v1' } }, extra: 1 }))
    agent.setApiKey('anthropic', 'test-not-a-key-0002')
    agent.setApiKey('mine', '$MINE_KEY')
    expect(read(agent.modelsPath)).toEqual({
      providers: { mine: { ...mine, apiKey: '$MINE_KEY' }, anthropic: { apiKey: 'test-not-a-key-0002', baseUrl: 'https://proxy.example/v1' } },
      extra: 1,
    })
    expect(agent.secrets()).toEqual(['test-not-a-key-0002'])

    expect(agent.removeProvider('mine')).toBe(true)
    expect(agent.removeProvider('mine')).toBe(false)
    expect(Object.keys(read(agent.modelsPath).providers)).toEqual(['anthropic'])
    expect(readdirSync(agent.path).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })

  test("the default model is settings.json's defaultProvider and defaultModel; Pi's other settings stay", () => {
    const { base } = tempBase()
    const agent = new AgentDir(join(base, 'agent'))
    agent.setDefaultModel('anthropic', 'claude-sonnet-4-5')
    expect(read(agent.settingsPath)).toEqual({ $schema: 'https://pi.dev/schemas/settings.schema.json', defaultProvider: 'anthropic', defaultModel: 'claude-sonnet-4-5' })
    writeFileSync(agent.settingsPath, JSON.stringify({ defaultThinkingLevel: 'high', httpProxy: 'http://proxy:3128', defaultModel: 'x' }))
    agent.setDefaultModel('openai', 'gpt-5.5')
    expect(read(agent.settingsPath)).toEqual({ defaultThinkingLevel: 'high', httpProxy: 'http://proxy:3128', defaultModel: 'gpt-5.5', defaultProvider: 'openai' })
  })

  test('a file that is not JSON is named, never quoted, and never rewritten', () => {
    const { base } = tempBase()
    const agent = new AgentDir(join(base, 'agent'))
    const broken = '{"providers": {"anthropic": {"apiKey": "[redacted]"'
    writeFileSync(agent.modelsPath, broken)
    const errors = [() => agent.models(), () => agent.setApiKey('anthropic', 'new-key-0123456789')].map((attempt) => {
      try {
        attempt()
        return undefined
      } catch (error) {
        return error
      }
    })
    for (const error of errors) {
      expect(error).toBeInstanceOf(AgentFileError)
      expect((error as Error).message).toBe(`${agent.modelsPath} is not valid JSON; fix it or remove it.`)
    }
    expect(readFileSync(agent.modelsPath, 'utf8')).toBe(broken)
    expect(agent.secrets()).toEqual([])
    writeFileSync(agent.modelsPath, JSON.stringify({ providers: [] }))
    expect(() => agent.models()).toThrow(`${agent.modelsPath} has no "providers" object of provider entries; fix it or remove it.`)
  })

  test("the version changes with every write of models.json or settings.json, and not with Pi's own auth.json or caches", () => {
    const { base } = tempBase()
    const agent = new AgentDir(join(base, 'agent'))
    const seen = [agent.version()]
    expect(agent.version()).toBe(seen[0]!)
    agent.setApiKey('anthropic', 'test-not-a-key-0001')
    seen.push(agent.version())
    agent.setApiKey('anthropic', 'test-not-a-key-0001')
    seen.push(agent.version())
    agent.setDefaultModel('anthropic', 'claude-sonnet-4-5')
    seen.push(agent.version())
    writeFileSync(join(agent.path, 'auth.json'), '{}')
    writeFileSync(join(agent.path, 'models-store.json'), '{}')
    expect(agent.version()).toBe(seen.at(-1)!)
    expect(new Set(seen).size).toBe(seen.length)
  })
})
