import type { ModelTunings } from '@bangent/protocol'
import { DurableObject } from 'cloudflare:workers'
import { RuntimeDO, catalog, probeProvider } from '../index'
import type { CustomProvider } from '../index'
import type { Computer, Env, SessionContext } from '../contracts'

export class RuntimeFixture extends RuntimeDO {
  async recover() {await this.alarm()}
}
type Configuration = { providers: Array<CustomProvider>; overrides?: ModelTunings; thinking?: string }
type Snapshot = Configuration & { revision: string }
type TestEnv = Omit<Env, 'COMPUTER'> & { RUNTIMES: DurableObjectNamespace<RuntimeFixture>; COMPUTER: DurableObjectNamespace<ComputerDO> }

export class ComputerDO extends DurableObject implements Computer {
  async platform(): Promise<Response> {throw new Error('Use the full Worker fixture for platform calls.')}
  async changeDefault(id: string, change: Parameters<Computer['changeDefault']>[1]) {await this.ctx.storage.put(`pref:${id}`, change)}
  async saveBrief(id: string, previous: string, body: string) {await this.ctx.storage.put(`brief:${id}`, { previous, body })}
  async configure(settings: Configuration) {
    const revision = crypto.randomUUID()
    await this.ctx.storage.put('settings', { ...settings, revision })
    return revision
  }
  async customProviders() {
    const settings = await this.ctx.storage.get<Snapshot>('settings')
    if (!settings) {throw new Error('Unexpected provider read')}
    await this.ctx.storage.put('reads', (await this.ctx.storage.get<number>('reads') ?? 0) + 1)
    return settings
  }
  async context(id: string): Promise<SessionContext> {
    const settings = await this.ctx.storage.get<Snapshot>('settings')
    const first = settings?.providers[0]
    const model = first ? { provider: first.id, id: first.models[0] } : { provider: 'fake', id: 'fake' }
    return { pi: id.startsWith('adapt') ? { home: 'home', trusted: true, mount: false } : undefined, session: { id, cwd: '/projects/demo', project: 'demo', title: 'Test' }, model, thinking: settings?.thinking, providerRevision: settings?.revision, memory: 'remember this', capture: `test-context-${id}`, brief: { revision: '1', body: 'project brief' } }
  }
  async digest(id: string, since: number) {
    const at = await this.ctx.storage.get<number>('reply-at') ?? Date.now() - 1000
    await this.ctx.storage.put('reply-at', at)
    return [
      { id, title: 'Same chat', excerpt: 'Do not include', at },
      { id: 'old', title: 'Old', excerpt: 'Not new', at: since },
      { id: 'other', title: 'Release\nreview', excerpt: 'Shipped. token=hidden', at },
      { id: 'other', title: 'Duplicate', excerpt: 'Not again', at },
      { id: 'future', title: 'Not yet', excerpt: 'Future', at: Date.now() + 1000 },
    ]
  }
  async recordUsage(id: string, call: Parameters<Computer['recordUsage']>[1]) {
    await this.ctx.storage.put(`${id}:${call.id}`, call)
  }
  async updateSession(id: string, patch: Parameters<Computer['updateSession']>[1]) {
    await this.ctx.storage.put(id, { ...await this.ctx.storage.get<object>(id), ...patch })
  }
  async attachment(id: string, sessionId: string) {
    if (id !== sessionId) {throw new Error('not found')}
    return { filename: 'a.txt', mediaType: 'text/plain', data: new TextEncoder().encode('attachment content') }
  }
  piFiles(global: boolean) {
    const files = global ? [
      { path: '.pi/agent/settings.json', hash: '', text: JSON.stringify({ packages: ['npm:pi-web-access', 'npm:pi-background-tasks', 'npm:billion-context'] }) },
      { path: '.pi/agent/AGENTS.md', hash: '', text: 'GLOBAL-resource-fixture' },
      { path: '.pi/agent/skills/example/SKILL.md', hash: '', text: '---\nname: example\ndescription: A skill description\n---\nHIDDEN-skill-body' },
    ] : [{ path: 'AGENTS.md', hash: '', text: 'LOCAL-resource-fixture' }]
    return { files, extensions: [], skipped: [] }
  }
  async read(path: string) {return await this.ctx.storage.get<Uint8Array>(`file:${path}`) ?? new Uint8Array()}
  async write(path: string, data: Uint8Array, _id: string, expectedHash?: string) {
    if (expectedHash && expectedHash !== new Uint8Array(await crypto.subtle.digest('SHA-256', await this.read(path))).toHex()) {throw new Error('conflict')}
    await this.ctx.storage.put(`file:${path}`, data)
  }
  async start(input: { jobId: string; command: string }) {
    if (input.command === 'legacy-node') {return { rejected: 'home-version' }}
    if (input.command === 'unconfirmed') {throw new Error('private RPC details')}
    if (await this.ctx.storage.get(input.jobId)) {throw new Error('Duplicate dispatch')}
    const watching = input.command === 'long-running' || input.command === 'lost-wake'
    const state = { state: watching || input.command === 'delayed' || input.command === 'hang' ? 'running' : 'succeeded', command: input.command, exitCode: 0, output: `Ran ${input.command}`, watching }
    await this.ctx.storage.put(input.jobId, state)
    if (input.command === 'lost-ack') {throw new Error('Lost acknowledgement')}
    return state
  }
  async status(id: string) {
    const job = await this.ctx.storage.get<{ state: string; command: string; observed?: boolean }>(id)
    if ((job?.command === 'long-running' || job?.command === 'lost-wake') && job.state === 'running') {
      await this.ctx.storage.put(id, { ...job, observed: true, state: job.observed ? 'succeeded' : 'running' })
    }
    if (job?.command === 'delayed') {await this.ctx.storage.put(id, { ...job, state: 'succeeded' })}
    return job ?? null
  }
  async stop(id: string) {await this.ctx.storage.put(id, { state: 'stopped', output: 'Stopped', exitCode: null })}
  async fetch() {
    const rows = await this.ctx.storage.list()
    rows.delete('settings')
    return Response.json(Object.fromEntries(rows))
  }
}

export default {
  async fetch(request: Request, env: TestEnv) {
    const path = new URL(request.url).pathname
    if (path === '/catalog' || path === '/configure') {
      const input = request.method === 'POST' ? await request.json<Configuration | Array<CustomProvider>>() : []
      const settings: Configuration = Array.isArray(input) ? { providers: input } : input
      if (path === '/catalog') {return Response.json(catalog(env, settings.providers, settings.overrides))}
      return Response.json(await env.COMPUTER.getByName('owner').configure(settings))
    }
    if (path === '/probe') {
      const signal = new URL(request.url).searchParams.has('aborted') ? AbortSignal.abort() : AbortSignal.timeout(5000)
      return Response.json(await probeProvider(await request.json(), signal))
    }
    if (path === '/rail') {return env.COMPUTER.getByName('owner').fetch(request)}
    const [, , , id, op] = path.split('/')
    const runtime = env.RUNTIMES.getByName(id)
    if (op === 'recover') {await runtime.recover(); return Response.json(true)}
    if (op === 'wake-job') {await runtime.jobEnded((await request.json<{ jobId: string }>()).jobId); return Response.json(true)}
    if (op === 'summarize') {return Response.json(await runtime.summarize('private memory excerpt') ?? null)}
    if (op === 'workbench') {return Response.json(await runtime.workbench())}
    if (op === 'branch') {return Response.json(await runtime.branch(new URL(request.url).searchParams.get('id') ?? undefined))}
    if (op === 'backup') {return Response.json(await runtime.backup())}
    if (op === 'shared') {return Response.json(await runtime.shared())}
    if (op === 'restore') {await runtime.restore(await request.json()); return Response.json(true)}
    if (op === 'purge') {await runtime.purge(); return Response.json(true)}
    return runtime.fetch(request)
  },
}
