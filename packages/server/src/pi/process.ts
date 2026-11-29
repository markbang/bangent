import { type ChildProcessByStdio, spawn } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import { resolveNode, resolvePiCli } from './cli'
import { type PiRecord, PiRpc, PiRpcError } from './rpc'

/** How every Pi the server starts is launched, on top of `--mode rpc`: extra arguments and variables. */
export type PiLaunch = { args: readonly string[]; env: Readonly<Record<string, string>> }

export interface PiProcess {
  readonly rpc: PiRpc
  readonly pid: number
  /** Resolves with the exit code, or the signal's name, once Pi and the stdout reader are done. */
  readonly exited: Promise<string>
  /** The end of Pi's stderr, for an error message. */
  stderr(): string
  /**
   * Ends stdin, Pi's orderly shutdown, as quitting the CLI does; terminates the process group only if Pi is still there after
   * `timeoutMs`. What Pi's commands started in the background and left running outlives it, as it would the CLI.
   */
  close(timeoutMs?: number): Promise<void>
}

const stderrLimit = 16 * 1024

/**
 * Starts `node <pi> --mode rpc <args>` in `cwd` as the leader of its own process group, so that closing it also ends the
 * commands its tools started. Pi's stdout is read as LF-separated JSON lines (`pi docs/rpc.md` §Framing).
 */
export function spawnPi({ cwd, args, env, onRecord }: { cwd: string; args: readonly string[]; env: Record<string, string>; onRecord: (record: PiRecord) => void }): PiProcess {
  const child: ChildProcessByStdio<Writable, Readable, Readable> = spawn(resolveNode(), [resolvePiCli(), '--mode', 'rpc', ...args], {
    cwd,
    env,
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stderr = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(-stderrLimit)
  })
  child.stdin.on('error', () => {})
  const rpc = new PiRpc((line) => {
    if (!child.stdin.writable) throw new Error("Pi's stdin is closed")
    child.stdin.write(line)
  }, onRecord)

  const decoder = new TextDecoder()
  let buffer = ''
  child.stdout.on('data', (chunk: Buffer) => {
    buffer += decoder.decode(chunk, { stream: true })
    for (let at = buffer.indexOf('\n'); at !== -1; at = buffer.indexOf('\n')) {
      const line = buffer.slice(0, at).replace(/\r$/, '')
      buffer = buffer.slice(at + 1)
      rpc.receive(line)
    }
  })

  const exited = new Promise<string>((resolve) => {
    const done = (code: number | null, signal: NodeJS.Signals | null) => {
      const how = signal ?? String(code)
      rpc.close(new PiRpcError('closed', `Pi exited (${how})${lastLine(stderr) ? `: ${lastLine(stderr)}` : ''}`))
      resolve(how)
    }
    let settled = false
    const once = (code: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return
      settled = true
      done(code, signal)
    }
    child.once('error', (error) => {
      stderr += `\n${error.message}`
      once(null, null)
    })
    child.once('close', once)
    // A process Pi started that kept Pi's stdout open would hold 'close' back; 'exit' is enough after a moment.
    child.once('exit', (code, signal) => setTimeout(() => once(code, signal), 2_000).unref())
  })

  const signal = (name: NodeJS.Signals) => {
    if (child.pid === undefined) return
    try {
      process.kill(-child.pid, name)
    } catch {}
  }

  const within = (ms: number) => Promise.race([exited.then(() => true), Bun.sleep(ms).then(() => false)])

  return {
    rpc,
    pid: child.pid ?? -1,
    exited,
    stderr: () => stderr,
    async close(timeoutMs = 5_000) {
      child.stdin.end()
      if (await within(timeoutMs)) return
      signal('SIGTERM')
      if (!(await within(2_000))) signal('SIGKILL')
      await exited
    },
  }
}

const lastLine = (text: string) => text.trim().split('\n').at(-1)?.trim() ?? ''
