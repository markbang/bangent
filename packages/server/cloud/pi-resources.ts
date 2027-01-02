import { readJson } from '@bangent/internal/http'
import { paths, piAdapters, piConfig, piSwitches } from '@bangent/protocol'
import type { JsonObject, PiPreferences, PiScope } from '@bangent/protocol'
import type { Hono } from 'hono'
import type { AuthEnv } from '../src/auth/http'
import type { Env } from './env'
import { busy, invalid } from './index-store'
import type { Index } from './index-store'

export function scope(index: Index, project?: string): PiScope {
  const home = index.sql.exec<{ id: string; mount: number }>('SELECT id,mount FROM pi_scope WHERE home=1').toArray()[0]
  const trusted = !!project && !!index.sql.exec('SELECT 1 FROM pi_scope WHERE id=? AND trusted=1', project).toArray().length
  return { home: home?.id, trusted, mount: !!home?.mount }
}

export function piRoutes(app: Hono<AuthEnv>, env: Env, index: Index) {
  const sql = index.sql
  const revision = () => sql.exec<{ value: string }>("SELECT value FROM settings WHERE id='pi-revision'").toArray()[0]?.value ?? ''
  async function load(id: string | undefined, global: boolean) {
    const path = global ? '.pi/agent/settings.json' : '.pi/settings.json'
    const ws = id ? env.WORKSPACES.getByName(id) : undefined
    const snapshot = await ws?.piFiles(global, true)
    const file = snapshot?.files.find(f => f.path === path)
    const settings = snapshot?.skipped.includes(path) ? undefined : piConfig(file?.text)
    return { ws, path, settings, hash: file?.hash ?? '', switches: piSwitches(settings ?? {}, snapshot?.extensions),
      skipped: snapshot?.skipped ?? [], detected: snapshot?.extensions ?? [] }
  }
  async function view(project?: string): Promise<PiPreferences> {
    const state = scope(index, project)
    const version = revision()
    const global = await load(state.home, true)
    const selected = project ? await load(project, false) : global
    if (revision() !== version) {throw busy()}
    const { hash, switches, skipped, detected } = selected
    return { ...state, project, revision: version, hash, switches, inherited: project ? global.switches : {}, skipped, detected, invalid: !selected.settings }
  }
  app.get(paths.piResources, async c => {
    const project = c.req.query('project')
    return c.json(await view(project ? index.project(project).id : undefined))
  })
  app.put(paths.piResources, async c => {
    const body = await readJson(c, 'Pi settings')
    if (body.revision !== revision()) {throw busy()}
    if ('project' in body && typeof body.project !== 'string') {throw invalid('Invalid project scope.')}
    const project = typeof body.project === 'string' ? index.project(body.project).id : undefined
    const state = scope(index, project)
    if ('home' in body && !project) {
      const home = typeof body.home === 'string' ? index.project(body.home).id : undefined
      if (!home && body.home !== null) {throw invalid('Select a Home project.')}
      sql.exec('UPDATE pi_scope SET home=0,mount=0 WHERE home=1')
      if (home) {sql.exec('INSERT INTO pi_scope(id,home) VALUES(?,1) ON CONFLICT(id) DO UPDATE SET home=1', home)}
    } else if (typeof body.mount === 'boolean' && state.home && !project) {
      sql.exec('UPDATE pi_scope SET mount=? WHERE id=?', Number(body.mount), state.home)
    } else if (typeof body.trusted === 'boolean' && project) {
      sql.exec('INSERT INTO pi_scope(id,trusted) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET trusted=excluded.trusted', project, Number(body.trusted))
    } else {
      const name = piAdapters.find(id => id === body.adapter)
      if (!name || project && !state.trusted || body.enabled !== null && typeof body.enabled !== 'boolean') {throw invalid('Select a trusted extension scope.')}
      const { ws, settings, path, hash } = await load(project ?? state.home, !project)
      if (!ws || !settings) {throw invalid('Check Home and settings.json.')}
      if (revision() !== body.revision || hash !== body.hash) {throw busy()}
      const current = settings.bangentExtensions
      const flags: JsonObject = piConfig(JSON.stringify(current)) ?? {}
      flags[name] = body.enabled
      const bytes = new TextEncoder().encode(JSON.stringify({ ...settings, bangentExtensions: flags }, null, 2) + '\n')
      if (bytes.length > 65_536) {throw invalid('settings.json is too large.')}
      await ws.write(path, bytes, '', hash).catch(() => {throw busy()})
    }
    sql.exec("INSERT OR REPLACE INTO settings VALUES ('pi-revision',?)", crypto.randomUUID())
    return c.json(await view(project))
  })
}
