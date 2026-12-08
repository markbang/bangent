import { paths } from '@bangent/protocol';
import { AgentFileError } from '../pi/agent-dir'
import { SettingsInputError } from '../settings/input'
import { ApiError, assertNoQuery, jsonCached, readJson } from '@bangent/internal/http'
import type { AgentRoutes, RouteDeps } from './context'

/** Settings errors are the user's to fix: bad input, or a file of Pi's the server will not rewrite. Neither quotes a key. */
const settingsChange = async <T>(change: Promise<T>) => {
  try {
    return await change
  } catch (error) {
    if (error instanceof SettingsInputError) {throw new ApiError(400, 'invalid-settings', error.message)}
    if (error instanceof AgentFileError) {throw new ApiError(409, 'invalid-settings-file', error.message)}
    throw error
  }
}

export function settingsRoutes(app: AgentRoutes, { pi }: RouteDeps) {
  const { settings } = pi

  app.get(paths.config, async (c) => jsonCached(c.req.raw, await settings.config()))

  app.get(paths.settings, async (c) => jsonCached(c.req.raw, await settings.view()))

  app.get(paths.settingsDiagnostics, async (c) => {
    c.header('cache-control', 'no-store')
    try {
      return c.json(await settings.diagnostics({ signal: c.req.raw.signal }))
    } catch (error) {
      if (c.req.raw.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
        return c.body(null, 503)
      }
      throw error
    }
  })

  app.put('/api/settings/providers/:id', async (c) => {
    assertNoQuery(c)
    const body = await readJson(c, '{ "apiKey"?: string, "config"?: object }', 'invalid-settings')
    return c.json(await settingsChange(settings.setProvider(c.req.param('id'), body)))
  })

  app.delete('/api/settings/providers/:id', async (c) => {
    assertNoQuery(c)
    return c.json(await settingsChange(settings.removeProvider(c.req.param('id'))))
  })

  app.put(paths.settingsModel, async (c) => {
    const body = await readJson(c, '{ "provider": string, "model": string, "thinking"?: string }', 'invalid-settings')
    return c.json(await settingsChange(settings.setModel(body)))
  })

  app.put(paths.settingsModelOverrides, async (c) => {
    const body = await readJson(c, '{ "modelOverrides": object }', 'invalid-settings')
    return c.json(await settingsChange(settings.setModelOverrides(body)))
  })

  app.get(paths.extensions, async (c) => c.json({ extensions: await settingsChange(settings.extensions()) }))

  app.on(['POST', 'DELETE'], paths.extensions, async (c) => {
    assertNoQuery(c)
    const { name } = await readJson(c, '{ "name": string }', 'invalid-settings')
    if (typeof name !== 'string') {throw new ApiError(400, 'invalid-settings', '"name" must be an npm package name.')}
    if (c.req.method === 'POST') {
      return c.json({ extensions: await settingsChange(settings.addExtension(name)) }, 201)
    }
    return c.json({ extensions: await settingsChange(settings.removeExtension(name)) })
  })
}
