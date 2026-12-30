import { closeSync, fsyncSync, openSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { replyProbe } from './outcome'
import { forward, inputOf, model, object, path, provider, Rejected, requireThat } from './text'
import type { Completion, Input, Message } from './text'

const baseUrl = 'https://api.cohub.live'
const version = '13.60.0'
type Transport = (url: string, init: RequestInit) => Promise<Response>
type Client = {
  models: { list(options: { spaceId: string }): Promise<Record<string, Array<{ provider: string; id: string; model?: { credential?: string } }>>> }
  space(id: string): { streamCompletion(input: Input, options: { signal: AbortSignal }): Completion }
}
export type Factory = (options: { baseUrl: string; fetch: Transport }) => Client

export async function officialEntry(sdkRoot: string) {
  const name = '@neta-art/cohub'
  const dir = join(sdkRoot, 'node_modules', name)
  const manifest: unknown = await Bun.file(join(dir, 'package.json')).json()
  const entry = Bun.resolveSync(name, sdkRoot)
  requireThat(object(manifest) && manifest.name === name && manifest.version === version &&
    realpathSync(entry) === realpathSync(join(dir, 'dist/index.js')), 'sdk-version')
  return entry
}

function isSdk(value: unknown): value is { createCohubClient: Factory } {
  return typeof value === 'object' && value !== null && 'createCohubClient' in value && typeof value.createCohubClient === 'function'
}

export async function official(sdkRoot: string): Promise<Factory> {
  const sdk: unknown = await import(await officialEntry(sdkRoot))
  requireThat(isSdk(sdk), 'sdk-entry')
  return sdk.createCohubClient
}

// Shared across supervisors and candidate heads. Even an empty slot left by a crash is spent.
export function reserve(directory: string) {
  for (let slot = 1; slot <= 40; slot++) {
    let fd: number
    try {
      fd = openSync(join(directory, `${slot}.json`), 'wx', 0o600)
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {continue}
      throw error
    }
    try {
      writeFileSync(fd, JSON.stringify({ slot, at: Date.now(), provider, model }))
      fsyncSync(fd)
    } finally {closeSync(fd)}
    const parent = openSync(directory, 'r')
    try {fsyncSync(parent)} finally {closeSync(parent)}
    return slot
  }
  throw new Rejected('budget-exhausted')
}

export type Evidence = {
  record: (event: Record<string, string | number | boolean>) => void
  inspect?: (messages: Array<Message>) => void
}
export type Keys = { control: string; pi: string }

export function gateway(create: Factory, { spaceId, target }: { spaceId: string; target: string }, keys: Keys, budgetDir: string, evidence: Evidence, dispatch: Transport = fetch) {
  requireThat(!!target && spaceId === target, 'space')
  const counts = { armed: false, attempts: 0, reserved: 0, sdkCalls: 0, fetchAttempts: 0, posts: 0, metas: 0, completed: 0, failed: false, catalog: 0 }
  const ids = new Set<string>()
  const stop = new AbortController()
  let ready = false, active = false, closed = false, expected = '', expires = 0, slot = 0
  let failure: string | undefined
  let client: Client
  const report = (event: string, details = {}) => evidence.record({ at: Date.now(), event, slot, ...counts, ...details })
  function fail(error: unknown) {
    if (counts.failed) {return}
    counts.failed = true
    failure = Rejected.reason(error, 'transport')
    stop.abort()
    report('failed', { reason: failure })
  }
  function seal() {
    closed = true
    if (active || counts.armed) {fail(new Rejected('unsettled'))}
  }
  async function transport(url: string, init: RequestInit) {
    const catalog = url === `${baseUrl}/api/models?spaceId=${spaceId}`
    if (catalog) {counts.catalog++} else {counts.fetchAttempts++}
    stop.signal.throwIfAborted()
    if (catalog) {
      requireThat(!active && !ready && counts.catalog === 1 && (init.method ?? 'GET') === 'GET' && !init.body, 'catalog-retry')
    } else {
      const headers = new Headers(init.headers)
      requireThat(url === `${baseUrl}/api/spaces/${spaceId}/completions` && init.method === 'POST' && active && !!expected &&
        init.body === expected && counts.fetchAttempts === counts.sdkCalls && headers.get('accept') === 'text/event-stream' &&
        headers.get('content-type') === 'application/json' && !!init.signal, 'unexpected-fetch')
      expected = ''
    }
    const signal = AbortSignal.any([stop.signal, init.signal ?? AbortSignal.timeout(15_000)])
    signal.throwIfAborted()
    const pending = dispatch(url, { method: init.method, body: init.body, headers: init.headers, redirect: 'error', signal, keepalive: false })
    if (!catalog) {counts.posts++}
    try {report(catalog ? 'catalog' : 'post')} catch {
      void pending.catch(() => {})
      throw new Rejected('evidence')
    }
    const response = await pending
    requireThat(response.status === 200, 'upstream-status')
    requireThat(catalog || response.headers.get('content-type')?.split(';')[0] === 'text/event-stream', 'not-sse')
    return response
  }
  async function control(req: Request) {
    try {
      const url = new URL(req.url)
      requireThat(req.headers.get('authorization') === `Bearer ${keys.control}` && req.method === 'POST' && !url.search && !req.body, 'control-denied')
      if (url.pathname === '/counts') {return Response.json(counts)}
      requireThat(!closed && !stop.signal.aborted && !active && !counts.armed, 'control')
      if (url.pathname === '/ready') {
        requireThat(!ready && !counts.catalog, 'setup')
        client = create({ baseUrl, fetch: transport })
        const catalog = await client.models.list({ spaceId })
        const entries = Object.values(catalog).flat().filter(m => m.provider === provider && m.id === model)
        requireThat(counts.catalog === 1 && entries.length > 0 && entries.every(entry => entry.model?.credential === 'platform'), 'model-unavailable')
        ready = true
        report('ready', { provider, model, version })
      } else {
        requireThat(ready && url.pathname === '/arm', 'not-ready')
        counts.armed = true
        expires = performance.now() + 30_000
        report('armed')
      }
      return Response.json(counts)
    } catch (error) {return denied(error)}
  }
  function denied(error: unknown) {
    fail(error)
    return new Response('request rejected', { status: 400 })
  }
  async function handle(req: Request, origin: string): Promise<Response> {
    try {
      counts.attempts++
      report('attempt')
      requireThat(!closed && ready && counts.armed && !active && !stop.signal.aborted && performance.now() < expires, 'unarmed')
      counts.armed = false
      active = true
      requireThat(req.headers.get('authorization') === `Bearer ${keys.pi}` && req.method === 'POST' && req.url === `${origin}${path}` &&
        !req.headers.has('origin') && req.headers.get('content-type')?.split(';')[0] === 'application/json', 'denied')
      const { input, tools } = inputOf(await req.json())
      const signal = AbortSignal.any([req.signal, stop.signal, AbortSignal.timeout(240_000)])
      signal.throwIfAborted()
      requireThat(performance.now() < expires, 'expired')
      evidence.inspect?.(structuredClone(input.messages))
      const probe = replyProbe(input.messages)
      expected = JSON.stringify({ ...input, stream: true })
      slot = reserve(budgetDir)
      counts.reserved++
      report('reserved', { tools, messages: input.messages.length })
      const target = client.space(spaceId)
      signal.throwIfAborted()
      counts.sdkCalls++
      const stream = target.streamCompletion(input, { signal })
      report('sdk')
      const body = new ReadableStream<Uint8Array>({
        async start(out) {
          try {
            const outcome = await forward(stream, signal, ids, (name, details) => {
              if (name === 'meta') {
                requireThat(counts.posts === counts.sdkCalls && !expected, 'no-post')
                counts.metas++
              }
              report(name, details)
            }, line => out.enqueue(new TextEncoder().encode(line)), probe)
            counts.completed++
            active = false
            report('complete', outcome)
            out.close()
          } catch (error) {
            fail(signal.aborted ? new Rejected('aborted') : error)
            out.error(new Error('completion failed'))
            await stream.return(undefined).catch(() => {})
          }
        },
        cancel() {fail(new Rejected('disconnected'))},
      })
      return new Response(body, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' } })
    } catch (error) {return denied(error)}
  }
  function verify() {
    const n = counts.completed
    requireThat(ready && !counts.failed && !active && !counts.armed && n > 0 && counts.catalog === 1 &&
      [counts.attempts, counts.reserved, counts.sdkCalls, counts.fetchAttempts, counts.posts, counts.metas].every(value => value === n), 'unbalanced')
    report('verified')
    return { ...counts }
  }
  return { handle, control, verify, seal, fail, stop, get failure() {return failure} }
}

export type Counts = ReturnType<ReturnType<typeof gateway>['verify']>
