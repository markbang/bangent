import { afterEach, describe, expect, test } from 'bun:test'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentFileError } from '../src/pi/agent-dir'
import { runNpm, summarizeNpmStderr } from '../src/pi/npm-extensions'

const dirs: Array<string> = []

afterEach(() => {
  for (const dir of dirs.splice(0)) {rmSync(dir, { recursive: true, force: true })}
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'bangent-npm-test-'))
  dirs.push(dir)
  return dir
}

function writeScript(dir: string, name: string, content: string): string {
  const path = join(dir, name)
  writeFileSync(path, content, 'utf8')
  chmodSync(path, 0o755)
  return path
}

describe('npm extension runner', () => {
  test('summarizes meaningful stderr tail lines and strips ANSI codes and secrets', () => {
    const raw = [
      '\u001b[33mnpm warn deprecated old@1.0.0\u001b[0m',
      'npm notice New minor version of npm available',
      'npm error code E404',
      'npm error 404 Not Found - GET https://user:supersecret@registry.example.test/missing - Bearer tok_secret_123 npm_abcdef123456',
      'npm error 404 \'missing@*\' is not in this registry.',
      'npm error A complete log of this run can be found in: /tmp/npm.log',
    ].join('\n')
    const summary = summarizeNpmStderr(raw)
    expect(summary).toContain('code E404')
    expect(summary).toContain('https://***@registry.example.test/missing')
    expect(summary).toContain('Bearer ***')
    expect(summary).not.toContain('supersecret')
    expect(summary).not.toContain('tok_secret_123')
    expect(summary).not.toContain('npm_abcdef123456')
    expect(summary).not.toContain('complete log')
    expect(summary).not.toContain('\u001b[')
  })

  test('surfaces sanitized stderr summary when npm fails', async () => {
    const dir = tempDir()
    const fakeNpm = writeScript(
      dir,
      'fake-npm',
      `#!/usr/bin/env bash
echo "npm error code E404" >&2
echo "npm error 404 Not Found - package does not exist" >&2
exit 1
`,
    )
    const err = await runNpm(['install', 'no-such-pkg'], { cwd: dir, command: fakeNpm, timeoutMs: 5000 }).catch((error: unknown) => error)
    if (!(err instanceof AgentFileError)) {throw new Error('expected AgentFileError')}
    expect(err.message).toContain('npm install failed:')
    expect(err.message).toContain('404 Not Found - package does not exist')
  })

  test('times out hanging npm subprocess and terminates the process tree', async () => {
    const dir = tempDir()
    const pidFile = join(dir, 'child.pid')
    const fakeNpm = writeScript(
      dir,
      'hang-npm',
      `#!/usr/bin/env bash
echo $$ > "${pidFile}"
echo "npm error stalling on registry" >&2
sleep 30
`,
    )
    const started = Date.now()
    const err = await runNpm(['install', 'slow-pkg'], { cwd: dir, command: fakeNpm, timeoutMs: 250 }).catch((error: unknown) => error)
    expect(Date.now() - started).toBeLessThan(3000)
    if (!(err instanceof AgentFileError)) {throw new Error('expected AgentFileError')}
    expect(err.message).toContain('npm install timed out')
    expect(err.message).toContain('stalling on registry')

    const pid = Number(readFileSync(pidFile, 'utf8').trim())
    expect(Number.isSafeInteger(pid) && pid > 0).toBe(true)
    await Bun.sleep(100)
    let alive = true
    try {
      process.kill(pid, 0)
    } catch {
      alive = false
    }
    expect(alive).toBe(false)
  })
})
