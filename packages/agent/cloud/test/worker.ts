import { DurableObject } from 'cloudflare:workers'
import { RuntimeDO, catalog } from '../index'
import type { Computer, Env, SessionContext } from '../contracts'

export { RuntimeDO }
type TestEnv = Omit<Env, 'COMPUTER'> & { RUNTIMES: DurableObjectNamespace<RuntimeDO>; COMPUTER: DurableObjectNamespace<ComputerDO> }

export class ComputerDO extends DurableObject implements Computer {
  async changeDefault(id: string, change: Parameters<Computer['changeDefault']>[1]) {await this.ctx.storage.put(`pref:${id}`, change)}
  async saveBrief(id: string, previous: string, body: string) {await this.ctx.storage.put(`brief:${id}`, { previous, body })}
  async context(id: string): Promise<SessionContext> {
    return { session: { id, cwd: '/projects/demo', project: 'demo', title: 'Test' }, model: { provider: 'fake', id: 'fake' }, memory: 'remember this', capture: `test-context-${id}`, brief: { revision: '1', body: 'project brief' } }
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
  async read(path: string) {return await this.ctx.storage.get<Uint8Array>(`file:${path}`) ?? new Uint8Array()}
  async write(path: string, data: Uint8Array, _id: string, expectedHash?: string) {
    if (expectedHash && expectedHash !== new Uint8Array(await crypto.subtle.digest('SHA-256', await this.read(path))).toHex()) {throw new Error('conflict')}
    await this.ctx.storage.put(`file:${path}`, data)
  }
  async start(input: { jobId: string; command: string }) {
    if (await this.ctx.storage.get(input.jobId)) {throw new Error('Duplicate dispatch')}
    const state = { state: input.command === 'delayed' || input.command === 'hang' ? 'running' : 'succeeded', command: input.command, exitCode: 0, output: `Ran ${input.command}` }
    await this.ctx.storage.put(input.jobId, state)
    return state
  }
  async status(id: string) {
    const job = await this.ctx.storage.get<{ state: string; command: string }>(id)
    if (job?.command === 'delayed') {await this.ctx.storage.put(id, { ...job, state: 'succeeded' })}
    return job ?? null
  }
  async stop(id: string) {await this.ctx.storage.put(id, { state: 'stopped', output: 'Stopped', exitCode: null })}
  async fetch() {return Response.json(Object.fromEntries(await this.ctx.storage.list()))}
}

export default {
  async fetch(request: Request, env: TestEnv) {
    const path = new URL(request.url).pathname
    if (path === '/catalog') {return Response.json(catalog(env))}
    if (path === '/rail') {return env.COMPUTER.getByName('owner').fetch(request)}
    const [, , , id, op] = path.split('/')
    const runtime = env.RUNTIMES.getByName(id)
    if (op === 'workbench') {return Response.json(await runtime.workbench())}
    if (op === 'branch') {return Response.json(await runtime.branch(new URL(request.url).searchParams.get('id') ?? undefined))}
    if (op === 'backup') {return Response.json(await runtime.backup())}
    if (op === 'shared') {return Response.json(await runtime.shared())}
    if (op === 'restore') {await runtime.restore(await request.json()); return Response.json(true)}
    if (op === 'purge') {await runtime.purge(); return Response.json(true)}
    return runtime.fetch(request)
  },
}
