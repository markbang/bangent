import { ApiError, readBodyWithLimit, readJson } from '@bangent/internal/http'
import { isPreviewPath, isViewerPath, maxFileChecks, paths, previewFileLimit, previewTextLimit, previewType } from '@bangent/protocol'
import type { Hono } from 'hono'
import type { AuthEnv } from '../src/auth/http'
import { download } from './attachments'
import type { Env } from './env'
import { busy, invalid } from './index-store'
import type { Index } from './index-store'
import { destination, s3Configured } from './storage'
import { maxFileSize, validPath } from './workspace'

export function projectRoutes(app: Hono<AuthEnv>, env: Env, index: Index, remove: (project: string) => Promise<void>) {
  app.get(paths.projects, (c) => c.json({
    root: '/projects', projects: index.projects().map(project => project.id === index.homeId ? { ...project, isHome: true } : project),
  }))
  app.post(paths.projects, async (c) => c.json({ project: index.createProject((await readJson(c, 'Project name')).name) }, 201))
  app.delete('/api/projects/:project', async (c) => {
    const project = index.project(c.req.param('project'))
    if (project.id === index.homeId) {
      throw invalid('Home stores global Pi resources and cannot be deleted.')
    }
    await remove(project.id)
    return c.body(null, 204)
  })
  app.on(['GET', 'PUT'], '/api/projects/:project/brief', async (c) => {
    const change = c.req.method === 'PUT' ? await readJson(c, 'Review the project brief.') : undefined
    const { id } = index.project(c.req.param('project'))
    if (!change) {
      return c.json(index.brief(id))
    }
    if (typeof change.revision !== 'string' || typeof change.body !== 'string') {
      throw invalid('Review the latest project brief.')
    }
    return c.json(index.saveBrief(id, change.revision, change.body))
  })
  const workspace = (project: string) => env.WORKSPACES.getByName(index.project(project).id)
  const resolve = (session?: string, project?: string) => workspace(session ? index.chat(session).project : (project ?? ''))
  app.get('/api/:scope{sessions|projects}/:id/preview', async (c) => {
    const id = c.req.param('id')
    const ws = resolve(c.req.param('scope') === 'sessions' ? id : undefined, id)
    const path = c.req.query('path') ?? ''
    const data = isPreviewPath(path) && (await ws.preview(path))
    if (!data) {
      return c.text('No preview for this file.', 404)
    }
    const known = previewType(path)
    if (data.length > (known ? previewFileLimit : previewTextLimit)) {
      return c.text('File too large to preview.', 413)
    }
    if (!known && data.includes(0)) {
      return c.text('Binary file.', 415)
    }
    return new Response(data.slice(), { headers: download(known ?? 'text/plain; charset=utf-8', path) })
  })
  app.get('/api/:scope{sessions|projects}/:id/files', async (c) => {
    const id = c.req.param('id')
    const session = c.req.param('scope') === 'sessions' ? id : undefined
    const ws = resolve(session, id)
    const { dir, q, recent } = c.req.query()
    if (dir === undefined) {
      return c.json({ files: await ws.files(q, true) })
    }
    if (dir && !isViewerPath(dir, 'folder')) {
      throw invalid('Invalid directory.')
    }
    const entries = (await ws.list(dir)).filter((entry) => isViewerPath(dir ? `${dir}/${entry.name}` : entry.name, entry.kind))
    if (session && dir === '' && recent === '1') {
      const row = index.chat(session)
      const files = row.shared || row.archived ? [] : (await ws.recent()).filter(({ path }) => isPreviewPath(path))
      const titles = new Map<string, string>()
      if (files.length) {
        const sources = [...new Set(files.map(({ source }) => source))]
        for (const chat of index.sql.exec<{ id: string; title: string }>(
          `SELECT c.id,c.title FROM json_each(?) AS src CROSS JOIN chats AS c
            WHERE c.id=src.value AND c.id!=? AND c.project=? AND c.shared=0 AND c.archived=0 AND c.deleted IS NULL`,
          JSON.stringify(sources),
          row.id,
          row.project,
        )) {
          titles.set(chat.id, chat.title)
        }
      }
      const edits = files
        .flatMap(({ path, source }) => {
          const title = titles.get(source)
          return title === undefined ? [] : [{ path, sessionId: source, title }]
        })
        .slice(0, 10)
      return c.json({ entries, recent: edits })
    }
    return c.json({ entries })
  })
  app.post('/api/sessions/:id/files/check', async (c) => {
    const { paths: asked } = await readJson(c, 'Array of paths')
    if (!Array.isArray(asked) || asked.length > maxFileChecks || !asked.every((p) => typeof p === 'string')) {
      throw invalid('Invalid file list.')
    }
    return c.json({ files: await resolve(c.req.param('id')).check(asked) })
  })
  app.get('/api/computer', async (c) => {
    const projects = []
    for (const project of index.projects()) {
      projects.push({ ...project, ...(await env.WORKSPACES.getByName(project.id).status()) })
    }
    const attachments = index.sql
      .exec<{ bytes: number }>('SELECT coalesce(sum(size),0) bytes FROM uploads WHERE object IS NOT NULL')
      .one().bytes
    return c.json({ projects, attachments, indexBytes: index.sql.databaseSize, s3: s3Configured(env) })
  })
  app.get('/api/projects/:project/manifest', async (c) => c.json(await workspace(c.req.param('project')).manifest()))
  app.post('/api/projects/:project/storage', async (c) => {
    const { path, hash, kind, nodeId, storage } = await readJson(c, 'Select a file and destination.')
    if (typeof path !== 'string' || typeof hash !== 'string' || !validPath(path)) {
      throw invalid('Select one file.')
    }
    if (kind === 's3' && !s3Configured(env)) {
      throw invalid('Configure S3 first.')
    }
    const ws = workspace(c.req.param('project'))
    try {
      await ws.relocate(path, hash, destination(kind, nodeId, storage))
    } catch {
      throw new ApiError(409, 'project-busy', 'Could not verify the copy. Check storage, connectivity and the file version.')
    }
    return c.json({ ok: true })
  })
  app.on(['GET', 'PUT', 'DELETE'], '/api/projects/:project/file', async (c) => {
    const ws = workspace(c.req.param('project'))
    const { path = '', hash, executable } = c.req.query()
    if (!validPath(path)) {
      throw invalid('Invalid file path.')
    }
    if (c.req.method === 'GET') {
      const data = await ws.read(path)
      return new Response(data.slice(), { headers: download('application/octet-stream', path) })
    }
    if (hash === undefined) {
      throw invalid('Supply the current hash or an empty hash for a new file.')
    }
    if (c.req.method === 'DELETE') {
      await ws.remove(path, hash).catch(() => {
        throw busy()
      })
    } else {
      const data = await readBodyWithLimit(c.req.raw, maxFileSize).catch(() => {
        throw invalid('File limit is 16 MiB.')
      })
      await ws.write(path, data, '', hash, executable === undefined ? undefined : executable === '1').catch(() => {
        throw busy()
      })
    }
    return c.json({ ok: true })
  })
}
