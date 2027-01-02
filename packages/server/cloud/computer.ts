import { piRoutes, scope } from './pi-resources'
import { DurableObject } from 'cloudflare:workers'
import { ApiError } from '@bangent/internal/http'
import { delivered, publishNotice } from '@bangent/internal/ntfy'
import { modelKey } from '@bangent/protocol'
import type { ChangeProjectDefault, TokenTotals } from '@bangent/protocol'
import { Hono } from 'hono'
import type { AuthEnv } from '../src/auth/http'
import { archiveRoutes } from './archive'
import { Attachments } from './attachments'
import { loginRoutes } from './auth'
import type { Catalog, Env, Probe } from './env'
import { Index, busy, missing, scrub, summary } from './index-store'
import type { Update } from './index-store'
import { CloudMemory } from './memory'
import { projectRoutes } from './projects'
import { grace, sessionRoutes } from './sessions'
import { Settings } from './settings'

// Keep login, credentials, confirmations and device management outside tool dispatch.
function platformRoute(request: Request) {
  const path = new URL(request.url).pathname
  const method = request.method
  if (path === '/api/projects' || path === '/api/sessions') {return method === 'GET' || method === 'POST'}
  if (path === '/api/settings') {return method === 'GET'}
  if (path === '/api/settings/model' || path === '/api/settings/model-overrides') {return method === 'PUT'}
  const session = /^\/api\/sessions\/[\w-]+(?:\/([\w-]+))?$/.exec(path)
  if (!session) {return false}
  const op = session[1]
  if (!op) {return ['GET', 'PATCH', 'DELETE'].includes(method)}
  if (method === 'GET') {return ['models', 'commands', 'fork-points', 'files', 'preview'].includes(op)}
  if (method === 'PUT') {return op === 'draft'}
  return method === 'POST' && ['prompt', 'abort', 'model', 'thinking', 'compact', 'fork', 'clone', 'bash', 'attachments'].includes(op)
}

export class Computer extends DurableObject<Env> {
  private readonly sql = this.ctx.storage.sql
  private readonly index = new Index(this.sql)
  private readonly uploads = new Attachments(this.sql, this.env.OBJECTS)
  private readonly memory: CloudMemory
  private readonly settings: Settings
  private readonly app = new Hono<AuthEnv>()
  private readonly platformRequests = new WeakSet<Request>()

  constructor(ctx: DurableObjectState, env: Env, catalog: Catalog, probe: Probe) {
    super(ctx, env)
    this.settings = new Settings(env, this.sql, catalog, probe)
    this.sql.exec('CREATE TABLE IF NOT EXISTS removed(project TEXT PRIMARY KEY)')
    const { app, index } = this
    // Only the owner index identifies Home. Install the policy before serving requests;
    // Pi and the relay can then write directly to the workspace without a storage flag.
    void ctx.blockConcurrencyWhile(async () => {
      if ((await ctx.storage.get('home-r2')) !== index.homeId) {
        await env.WORKSPACES.getByName(index.homeId).enableHomeR2()
        await ctx.storage.put('home-r2', index.homeId)
      }
    })
    app.get('/api/shared/sessions/:id', async (c) => {
      c.header('cache-control', 'no-store')
      const id = c.req.param('id')
      if (!index.chat(id).shared) {
        throw missing()
      }
      const { messages } = await env.RUNTIMES.getByName(id).shared()
      const row = index.chat(id)
      if (!row.shared) {
        throw missing()
      }
      return c.json({ title: row.title, messages })
    })
    this.memory = new CloudMemory(index, loginRoutes(app, env, this.sql, this.platformRequests))
    this.settings.routes(app)
    piRoutes(app, env, index)
    sessionRoutes(app, env, index, () => this.schedule())
    this.memory.routes(app, env)
    const moving = new Set<string>()
    app.use('/api/projects/:project/storage', async (c, next) => {
      if (c.req.method !== 'POST') {
        return next()
      }
      if (moving.size) {
        throw busy()
      }
      moving.add('storage')
      try {
        await next()
      } finally {
        moving.delete('storage')
      }
    })
    app.delete('/api/nodes/:device', async (c) => {
      if (moving.size) {
        throw busy()
      }
      moving.add('revoke')
      try {
        const node = c.req.param('device')
        for (const { id } of index.projects()) {
          const { tiers } = await env.WORKSPACES.getByName(id).status()
          if (tiers.some((tier) => tier.kind === 'volume' && tier.node === node)) {
            throw new ApiError(409, 'project-busy', 'Move files off this device before revoking it.')
          }
        }
        return await env.RELAY.getByName('owner').fetch(c.req.raw)
      } finally {
        moving.delete('revoke')
      }
    })
    projectRoutes(app, env, index, (id) => this.removeProject(id))
    archiveRoutes(app, env, index, this.uploads, () => this.schedule())
    this.uploads.routes(app)
    app.all('/api/nodes/*', (c) => env.RELAY.getByName('owner').fetch(c.req.raw))
    app.all('/api/sessions/:id/*', (c) => {
      const row = index.chat(c.req.param('id'))
      if ((row.archived || row.shared) && c.req.path.endsWith('/follow-ups')) {
        throw missing()
      }
      return env.RUNTIMES.getByName(row.id).fetch(c.req.raw)
    })
    app.onError((error, c) => {
      if (error instanceof ApiError) {
        return c.json({ error: { code: error.code, message: error.message } }, error.status)
      }
      return c.json(
        { error: { code: 'internal', message: 'Operation failed. Check the project, device and storage, then try again.' } },
        500,
      )
    })
    app.notFound((c) => c.json({ error: { code: 'not-found', message: 'Unknown route.' } }, 404))
  }

  override async fetch(request: Request) {
    const response = await this.app.fetch(request)
    if (response.status === 204 && request.method === 'GET' && new URL(request.url).pathname === '/' && !this.settings.view().model) {
      return new Response(null, {status:302, headers: { location: '/settings', 'cache-control': 'no-store' }})
    }
    return response
  }

  /** Durable Object RPC only. Recheck the caller on every step of multi-request actions. */
  async platform(caller: string, request: Request) {
    const row = this.index.chat(caller)
    if (row.shared || row.archived || !platformRoute(request)) {
      return Response.json({ error: { code: 'forbidden', message: 'Unavailable to this Chat.' } }, { status: 403 })
    }
    this.platformRequests.add(request)
    return this.app.fetch(request)
  }

  customProviders() {
    return this.settings.snapshot()
  }

  async piMount() {
    const { home, mount } = scope(this.index)
    if (!mount) {return}
    const files = await this.env.WORKSPACES.getByName(home).piMount()
    if (scope(this.index).mount) {return files}
  }
  commandEnvironment() {
    return this.settings.environment.snapshot()
  }

  context(id: string, question = '', currentProject?: string) {
    const row = this.index.chat(id)
    const session = { ...summary(row), cwd: this.index.project(row.project).path }
    const privateChat = !row.shared && !row.archived
    if (privateChat && currentProject === row.project) {
      return { session, providerRevision: this.settings.modelRevision }
    }
    const { models, model, modelRevision } = this.settings.view()
    const chosen = models.find((m) => modelKey(m) === model)
    const defaults = privateChat ? this.index.defaults(row.project) : []
    const brief = privateChat ? this.index.brief(row.project) : { revision: '', body: '' }
    const recall = privateChat ? this.memory.recall(id, row.project, question) : { memory: '' }
    return {
      session,
      model: chosen ? { provider: chosen.provider, id: chosen.id } : { provider: 'openai', id: 'gpt-4.1-mini' },
      providerRevision: modelRevision,
      pi: privateChat ? scope(this.index, row.project) : undefined,
      thinking: chosen?.thinkingLevel,
      defaults,
      brief,
      ...recall,
    }
  }
  saveBrief(id: string, previous: string, body: string) {
    const row = this.index.chat(id)
    if (row.archived || row.shared) {
      throw missing()
    }
    this.index.saveBrief(row.project, previous, body)
  }
  digest(sessionId: string, since: number) {
    const row = this.index.chat(sessionId)
    if (row.shared || row.archived) {
      return []
    }
    return this.index
      .sources(row.project, sessionId)
      .filter((item) => item.at > since)
      .slice(0, 3)
      .map(({ source, title, excerpt, at }) => ({ id: source, title: scrub(title), excerpt: excerpt.slice(0, 600), at }))
  }
  updateSession(id: string, patch: Update) {
    this.index.update(id, patch)
    if (patch.result && this.settings.notifications) {
      this.sql.exec(
        'INSERT OR REPLACE INTO notices VALUES(?,?,?,?)',
        id,
        patch.result.id,
        Date.now() + 15_000,
        Date.now() + 600_000,
      )
    }
    if (patch.result || patch.excerpt) {
      this.schedule()
    }
  }
  changeDefault(id: string, change: ChangeProjectDefault) {
    return this.index.changeDefault(this.index.chat(id), change)
  }
  recordUsage(session: string, call: { id: string; provider: string; model: string; tokens: TokenTotals; cost: number }) {
    const {
      id,
      provider,
      model,
      cost,
      tokens: { input, output, cacheRead, cacheWrite },
    } = call
    this.sql.exec(
      'INSERT OR IGNORE INTO usage VALUES(?,?,?,?,?,?,?,?,?,?,?)',
      id,
      session,
      this.index.chat(session).project,
      Date.now(),
      provider,
      model,
      input,
      output,
      cacheRead,
      cacheWrite,
      cost,
    )
  }
  attachment(id: string, sessionId: string) {
    return this.uploads.read(id, this.index.chat(sessionId).id)
  }

  private async removeProject(id: string) {
    const status = await this.env.WORKSPACES.getByName(id).status()
    if (
      id === this.index.homeId ||
      status.busy ||
      this.sql.exec('SELECT 1 FROM chats WHERE project=? AND (running OR waiting) LIMIT 1', id).toArray().length
    ) {
      throw busy()
    }
    this.index.project(id)
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('INSERT INTO removed VALUES(?)', id)
      this.sql.exec('DELETE FROM projects WHERE id=?', id)
      this.sql.exec('DELETE FROM pi_scope WHERE id=?', id)
      this.sql.exec("UPDATE settings SET value=? WHERE id='pi-revision'", crypto.randomUUID())
      this.sql.exec('DELETE FROM briefs WHERE project=?', id)
      this.sql.exec('DELETE FROM preferences WHERE project=?', id)
      this.sql.exec('DELETE FROM memory_budget WHERE project=?', id)
      this.sql.exec('DELETE FROM memories WHERE source IN (SELECT id FROM chats WHERE project=?)', id)
      this.sql.exec('UPDATE chats SET deleted=-1,shared=0 WHERE project=?', id)
    })
    for (const row of this.sql.exec<{ id: string }>('SELECT id FROM chats WHERE project=?', id)) {
      this.index.changed(row.id)
    }
    this.schedule()
  }
  private schedule(delay = 0) {
    const now = Date.now()
    const at = this.sql
      .exec<{ at: number | null }>(
        `SELECT min(at) at FROM (
      SELECT min(deleted)+? at FROM chats WHERE deleted IS NOT NULL
      UNION ALL SELECT 0 FROM removed
      UNION ALL SELECT min(due) FROM notices
      UNION ALL SELECT min(due) FROM memories
    )`,
        grace,
      )
      .one().at
    if (at !== null) {
      this.ctx.waitUntil(this.ctx.storage.setAlarm(Math.max(now + delay, at)))
    }
  }
  private async notify() {
    const now = Date.now()
    this.sql.exec(
      `DELETE FROM notices WHERE expires<=? OR NOT EXISTS (SELECT 1 FROM chats WHERE id=chat AND result=notices.result AND deleted IS NULL AND shared=0 AND archived=0)`,
      now,
    )
    const next = this.sql
      .exec<{
        chat: string
        result: string
        outcome: string
      }>(`SELECT chat,n.result,outcome FROM notices n JOIN chats c ON c.id=n.chat WHERE due<=? ORDER BY due LIMIT 1`, now)
      .toArray()[0]
    if (!next) {
      return
    }
    const config = this.settings.notifications
    this.sql.exec('UPDATE notices SET due=? WHERE chat=?', now + 60_000, next.chat)
    if (!config || (await publishNotice(config, next.outcome).then(delivered, () => false))) {
      this.sql.exec('DELETE FROM notices WHERE chat=? AND result=?', next.chat, next.result)
    }
  }
  override async alarm() {
    await this.notify()
    await this.memory.consolidate(this.env)
    let retry = false
    for (const { id } of this.sql
      .exec<{ id: string }>('SELECT id FROM chats WHERE deleted<=? LIMIT 32', Date.now() - grace)
      .toArray()) {
      try {
        await this.env.RUNTIMES.getByName(id).purge()
        await this.uploads.purge(id)
        this.sql.exec('DELETE FROM memories WHERE source=?', id)
        this.sql.exec('DELETE FROM skip_memory WHERE source=?', id)
        this.sql.exec('DELETE FROM chats WHERE id=?', id)
      } catch {
        retry = true
      }
    }
    for (const { project } of this.sql.exec<{ project: string }>('SELECT project FROM removed LIMIT 4').toArray()) {
      try {
        await this.env.WORKSPACES.getByName(project).purge()
        this.sql.exec('DELETE FROM removed WHERE project=?', project)
      } catch {
        retry = true
      }
    }
    this.schedule(retry ? 300_000 : 0)
  }
}
