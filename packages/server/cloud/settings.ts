import { ApiError, readJson } from '@bangent/internal/http'
import { ntfyConfig } from '@bangent/internal/ntfy'
import { usageReport } from '@bangent/internal/usage-report'
import type { Group } from '@bangent/internal/usage-report'
import { modelKey, paths } from '@bangent/protocol'
import type { SettingsView } from '@bangent/protocol'
import type { Hono } from 'hono'
import type { AuthEnv } from '../src/auth/http'
import type { Catalog, Env, Probe } from './env'
import { ProviderStore } from './provider-store'
import { providerRoutes } from './providers'
import { invalid } from './index-store'

export class Settings {
  readonly notifications: ReturnType<typeof ntfyConfig>
  readonly providers: ProviderStore
  private readonly configurationError?: string
  constructor(
    private env: Env,
    private sql: SqlStorage,
    private catalog: Catalog,
    private probe: Probe,
  ) {
    this.providers = new ProviderStore(sql, env.OBJECTS)
    try {
      this.notifications = ntfyConfig(env)
    } catch {
      this.configurationError = 'Set BANGENT_NTFY_URL to https://host/topic.'
    }
  }

  view(): SettingsView {
    const managed = this.providers.list()
    const models = this.catalog(this.env, managed.map(({ id, config }) => ({ id, ...config, apiKey: '', headers: {} })))
    const builtins = new Set(models.map(m => m.provider))
    for (const { id } of managed) {builtins.delete(id)}
    const provider = this.env.BANGENT_PROVIDER === 'fake' ? 'fake' : 'pi'
    const pref = this.sql.exec<{ value: string }>("SELECT value FROM settings WHERE id='model'").toArray()[0]?.value
    const key = pref ?? this.env.BANGENT_MODEL ?? 'openai/gpt-4.1-mini'
    const selected = models.find((item) => modelKey(item) === key) ?? models[0]
    const level = this.sql.exec<{ value: string }>("SELECT value FROM settings WHERE id='thinking'").toArray()[0]?.value
    if (selected && level && selected.thinkingLevels?.includes(level)) {
      selected.thinkingLevel = level
    }
    return {
      computer: true,
      provider,
      status: selected ? 'ready' : 'needs-setup',
      model: selected ? modelKey(selected) : null,
      models,
      providers: [...managed, ...[...builtins].map((id) => ({ id, key: provider !== 'fake', config: {} }))],
      modelOverrides: {},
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
      this.sql.exec("INSERT OR REPLACE INTO settings VALUES ('model',?), ('thinking',?)", modelKey(item), thinking ?? '')
      return c.json(this.view())
    })
    providerRoutes(app, this.providers, this.probe, () => this.view())
    app.on(['PUT', 'POST', 'DELETE'], [paths.settingsModelOverrides, paths.extensions], () => {
      throw new ApiError(400, 'invalid-settings', 'Only built-in Worker extensions and model metadata are supported.')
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
