import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import * as fs from 'node:fs'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { nextSettings, SettingsInputError, withoutCredential } from '../../server/settings/input'
import { SettingsFileError, SettingsStore } from '../../server/settings/store'
import { cleanup, tempBase } from '../runtime/helpers'

afterEach(cleanup)

const dummy = 'test-settings-not-a-key-0123456789'
const mode = (path: string) => statSync(path).mode & 0o777

describe('settings file', () => {
  test('saves owner-only through a rename, loads after a restart, and deletes', () => {
    const { data } = tempBase()
    const path = join(data, 'settings.json')
    const first = new SettingsStore({ path })
    expect(first.get()).toBeUndefined()
    expect(existsSync(path)).toBe(false)

    first.save({ provider: 'anthropic', model: 'claude-sonnet-4-5', credentials: { anthropic: { auth: 'api-key', value: dummy } } })
    expect(mode(path)).toBe(0o600)
    expect(readdirSync(data)).toEqual(['settings.json'])
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ version: 1, provider: 'anthropic', model: 'claude-sonnet-4-5', credentials: { anthropic: { auth: 'api-key', value: dummy } } })

    chmodSync(path, 0o644)
    const inode = statSync(path).ino
    first.save({ provider: 'openai', model: 'gpt-5.5', credentials: {} })
    expect(statSync(path).ino).not.toBe(inode)
    expect(mode(path)).toBe(0o600)
    expect(readdirSync(data)).toEqual(['settings.json'])

    const restarted = new SettingsStore({ path })
    expect(restarted.get()).toEqual({ provider: 'openai', model: 'gpt-5.5', credentials: {} })
    restarted.delete()
    expect(existsSync(path)).toBe(false)
    expect(new SettingsStore({ path }).get()).toBeUndefined()
  })

  test('a damaged file stops the server with its path and never its content', () => {
    const { data } = tempBase()
    mkdirSync(data, { recursive: true })
    const path = join(data, 'settings.json')
    const errors: string[] = []
    for (const body of [`{"version":1,"provider":"anthropic","credentials":{"anthropic":{"auth":"api-key","value":"${dummy}"`, `{"version":1,"provider":"anthropic","credentials":{"anthropic":{"auth":"password","value":"${dummy}"}}}`, `${dummy}`]) {
      writeFileSync(path, body)
      try {
        new SettingsStore({ path })
        errors.push('loaded')
      } catch (error) {
        expect(error).toBeInstanceOf(SettingsFileError)
        errors.push((error as Error).message)
      }
    }
    console.log(`settings-evidence damaged-file: ${JSON.stringify(errors)}`)
    expect(errors).toEqual([
      `The settings file ${path} is not valid (not JSON); fix it or delete it to use the environment only.`,
      `The settings file ${path} is not valid (the credential for "anthropic" is malformed); fix it or delete it to use the environment only.`,
      `The settings file ${path} is not valid (not JSON); fix it or delete it to use the environment only.`,
    ])
    expect(errors.join('')).not.toContain(dummy)
  })
})

describe('settings input', () => {
  test('a save keeps credentials per provider, defaults the model, and refuses bad input without quoting the credential', () => {
    const saved = nextSettings(undefined, { provider: 'anthropic', auth: 'subscription-token', credential: dummy })
    expect(saved).toEqual({ provider: 'anthropic', model: 'claude-sonnet-4-5', credentials: { anthropic: { auth: 'subscription-token', value: dummy } } })
    const switched = nextSettings(saved, { provider: 'openai', model: 'gpt-5.4-mini' })
    expect(switched).toEqual({ provider: 'openai', model: 'gpt-5.4-mini', credentials: saved.credentials })
    expect(nextSettings(switched, { provider: 'openai', credential: 'test-openai-not-a-key' }).credentials.openai).toEqual({ auth: 'api-key', value: 'test-openai-not-a-key' })
    expect(nextSettings(saved, { provider: 'fake' })).toEqual({ provider: 'fake', credentials: saved.credentials })
    expect(withoutCredential(saved, 'anthropic')).toEqual({ provider: 'anthropic', model: 'claude-sonnet-4-5', credentials: {} })

    const refused: string[] = []
    for (const body of [
      { provider: 'e2b' },
      { provider: 'anthropic', model: 'gpt-5.5' },
      { provider: 'anthropic', credential: dummy },
      { provider: 'anthropic', auth: 'api-key', credential: `${dummy} trailing` },
      { provider: 'openai', credential: 42 },
      { provider: 'fake', credential: dummy },
    ]) {
      try {
        nextSettings(saved, body)
        refused.push('accepted')
      } catch (error) {
        expect(error).toBeInstanceOf(SettingsInputError)
        refused.push((error as Error).message)
      }
    }
    console.log(`settings-evidence refused-input: ${JSON.stringify(refused)}`)
    expect(refused).toEqual([
      '"provider" must be one of anthropic, openai, google, openrouter, deepseek, fake.',
      '"model" must be one of claude-sonnet-4-5, claude-sonnet-5-5, claude-opus-5-5, claude-haiku-5-5 for Anthropic.',
      '"auth" must be one of api-key, subscription-token for Anthropic.',
      '"credential" must be at most 4096 printable characters with no spaces.',
      '"credential" must be a string.',
      'The fake provider takes no credential.',
    ])
    expect(refused.join('')).not.toContain(dummy)
  })
})

describe('settings file mode at load', () => {
  test('an existing file with broader bits is made 0600 before it is read; a failed chmod stops with the path only', () => {
    const { data } = tempBase()
    mkdirSync(data, { recursive: true })
    const path = join(data, 'settings.json')
    writeFileSync(path, JSON.stringify({ version: 1, provider: 'anthropic', credentials: { anthropic: { auth: 'api-key', value: dummy } } }))
    chmodSync(path, 0o644)
    expect(new SettingsStore({ path }).get()?.provider).toBe('anthropic')
    expect(mode(path)).toBe(0o600)

    chmodSync(path, 0o640)
    const chmod = spyOn(fs, 'chmodSync').mockImplementation(() => {
      throw new Error('EPERM')
    })
    let message = ''
    try {
      new SettingsStore({ path })
    } catch (error) {
      expect(error).toBeInstanceOf(SettingsFileError)
      message = (error as Error).message
    } finally {
      chmod.mockRestore()
    }
    console.log(`settings-evidence chmod-failed: ${JSON.stringify(message)}`)
    expect(message).toBe(`The settings file ${path} has mode 640 and could not be made owner-only (0600); fix its owner or mode.`)
  })
})
