import { ApiError, assertNoQuery, readJson } from '@bangent/internal/http'
import { ntfyConfig } from '@bangent/internal/ntfy'
import { usageReport } from '@bangent/internal/usage-report'
import type { Group } from '@bangent/internal/usage-report'
import { modelKey, paths } from '@bangent/protocol'
import type { ManagedProvider, ModelTunings, SettingsView } from '@bangent/protocol'
import type { Hono } from 'hono'
import type { AuthEnv } from '../src/auth/http'
import { CommandEnvironment } from './command-environment'
import type { Catalog, Env, Probe } from './env'
import { parseTunings } from './model-tuning'
import { ProviderStore } from './provider-store'
import { providerRoutes } from './providers'
import { invalid } from './index-store'

export class Settings {
  readonly notifications: ReturnType<typeof ntfyConfig>
  readonly providers: ProviderStore
  readonly environment: CommandEnvironment
  private readonly configurationError?: string
  constructor(
    private env: Env,
    private sql: SqlStorage,
    private catalog: Catalog,
    private probe: Probe,
  ) {
    this.providers = new ProviderStore(sql, env.OBJECTS)
    this.environment = new CommandEnvironment(sql, env.OBJECTS)
    try {
      this.notifications = ntfyConfig(env)
    } catch {
      this.configurationError = 'Set BANGENT_NTFY_URL to https://host/topic.'
    }
  }

  private value(id: string) {
    return this.sql.exec<{ value: string }>('SELECT value FROM settings WHERE id=?', id).toArray()[0]?.value
  }

  private get overrides(): ModelTunings {
    const raw = this.value('model-overrides')
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only the validated model settings routes write this row.
    if (raw) {return JSON.parse(raw) as ModelTunings}
    const level = this.value('thinking')
    const key = this.value('model')
    return key && level ? { [key]: { thinkingLevel: level } } : {}
  }

  private saveOverrides(overrides: ModelTunings) {
    this.sql.exec("INSERT OR REPLACE INTO settings VALUES ('model-overrides',?), ('model-revision',?), ('thinking','')",
      JSON.stringify(overrides), crypto.randomUUID())
  }

  private revision(providers: string) {
    return `${providers}:${this.value('model-revision') ?? ''}`
  }

  get modelRevision() {
    return this.revision(this.providers.revision)
  }

  async snapshot() {
    const { revision, providers } = await this.providers.snapshot()
    return { revision: this.revision(revision), providers, overrides: this.overrides }
  }

  private models(managed: Array<ManagedProvider>, overrides?: ModelTunings) {
    return this.catalog(this.env, managed.map(({ id, config }) => ({ id, ...config, apiKey: '', headers: {} })), overrides)
  }

  view(): SettingsView {
    const managed = this.providers.list()
    const overrides = this.overrides
    const models = this.models(managed, overrides)
    const builtins = new Set(models.map(m => m.provider))
    for (const { id } of managed) {builtins.delete(id)}
    const provider = this.env.BANGENT_PROVIDER === 'fake' ? 'fake' : 'pi'
    const key = this.value('model') ?? this.env.BANGENT_MODEL ?? 'openai/gpt-4.1-mini'
    const selected = models.find((item) => modelKey(item) === key) ?? models[0]
    const active = new Set(models.map(modelKey))
    return {
      computer: true,
      provider,
      status: selected ? 'ready' : 'needs-setup',
      model: selected ? modelKey(selected) : null,
      models,
      providers: [...managed, ...[...builtins].map((id) => ({ id, key: provider !== 'fake', config: {} }))],
      modelOverrides: Object.fromEntries(Object.entries(overrides).filter(([id]) => active.has(id))),
      modelRevision: this.revision(managed.map(item => item.revision).join('.')),
      environment: this.environment.list(),
      agentDir: 'Cloudflare',
      ...(this.configurationError && { error: this.configurationError }),
    }
  }

  routes(app: Hono<AuthEnv>) {
    app.get(paths.config, (c) => {
      const { provider, status, model, agentDir, error } = this.view()
      return c.json({
        provider,
        requestedProvider: provider,
        status,
        model: model ?? undefined,
        agentDir,
        error,
        workspaceRoot: '/projects',
        workspaceRootSource: 'default',
        computer: true,
      })
    })
    app.get(paths.settings, (c) => c.json(this.view()))
    app.get(paths.extensions, (c) => c.json({ extensions: [] }))
    app.put(paths.settingsModel, async (c) => {
      const { provider, model, thinking } = await readJson(c, 'Choose a configured model.')
      const item = this.view().models.find((m) => m.provider === provider && m.id === model)
      if (!item || (thinking !== undefined && (typeof thinking !== 'string' || !item.thinkingLevels?.includes(thinking)))) {
        throw invalid('Model or thinking level unavailable.')
      }
      const key = modelKey(item)
      if (thinking !== undefined) {
        const overrides = this.overrides
        this.saveOverrides({ ...overrides, [key]: { ...overrides[key], thinkingLevel: thinking } })
      } else if (this.value('thinking')) {
        this.saveOverrides(this.overrides)
      }
      this.sql.exec("INSERT OR REPLACE INTO settings VALUES ('model',?)", key)
      return c.json(this.view())
    })
    app.put(paths.settingsModelOverrides, async (c) => {
      assertNoQuery(c)
      const { modelOverrides, revision } = await readJson(c, 'Model overrides', 'invalid-settings')
      if (revision !== undefined && revision !== this.modelRevision) {
        throw new ApiError(409, 'invalid-settings', 'Models changed. Reload and try again.')
      }
      this.saveOverrides(parseTunings(modelOverrides, this.models(this.providers.list())))
      return c.json(this.view())
    })
    this.environment.routes(app, () => this.view())
    providerRoutes(app, this.providers, this.probe, () => this.view())
    app.on(['PUT', 'POST', 'DELETE'], paths.extensions, () => {
      throw new ApiError(400, 'invalid-settings', 'Only built-in Worker extensions are supported.')
    })
    app.get(paths.settingsDiagnostics, async (c) => {
      const checkedAt = Date.now()
      const { models, model, status } = this.view()
      const selected = models.find((m) => modelKey(m) === model)
      const agentLatency = Date.now() - checkedAt
      const response = await this.env.RELAY.getByName('owner').fetch(new Request('https://internal/api/nodes'))
      const result: unknown = await response.json()
      const online = !!(
        result &&
        typeof result === 'object' &&
        'nodes' in result &&
        Array.isArray(result.nodes) &&
        result.nodes.some((node: { online: boolean }) => node.online)
      )
      return c.json({
        checkedAt,
        server: { status: 'ok', code: 'ready', latencyMs: 0 },
        agent: { status: selected ? 'ok' : 'needs-setup', code: status, latencyMs: agentLatency },
        sandbox: {
          status: online ? 'ok' : 'unreachable',
          code: online ? 'remote' : 'sandbox-unreachable',
          mode: 'remote',
          latencyMs: Date.now() - checkedAt - agentLatency,
        },
        model: { status, code: status, provider: selected?.provider ?? null, model: selected?.id ?? null },
      })
    })
    app.get('/api/usage', (c) => {
      try {
        return c.json(
          usageReport(
            c.req.query('tz') ?? 'UTC',
            Date.now(),
            (id) => id,
            (bucket, start, end) =>
              this.sql
                .exec<Group>(
                  `SELECT cast(at / ? as INTEGER) bucket, provider, model, project cwd, sum(input) input, sum(output) output,
           sum(cacheRead) cache_read, sum(cacheWrite) cache_write, sum(cost) cost, count(*) calls FROM usage WHERE at>=? AND at<?
           GROUP BY bucket,provider,model,project`,
                  bucket,
                  start,
                  end,
                )
                .toArray(),
          ),
        )
      } catch (error) {
        if (error instanceof RangeError) {
          throw new ApiError(400, 'invalid-query', 'Invalid time zone.')
        }
        throw error
      }
    })
  }
}
