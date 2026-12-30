import { memoryPageHeader, paths } from '@bangent/protocol'
import { projectMemoryResult } from './project-memory'
import { realpathSync, rmSync } from 'node:fs'
import { projectTranscripts } from '../pi/runtime'
import { ProjectError, ProjectExistsError } from '../projects/projects'
import { InvalidFileQueryError, listDirectory, listFiles } from '../files/list-files'
import { readPreview } from '../files/preview'
import { ApiError, assertNoQuery, jsonCached, readJson } from '@bangent/internal/http'
import type { AgentRoutes, RouteDeps, SessionAccess } from './context'

function removeTranscript(file: string): void {
  try {
    if (realpathSync(file) !== file) {throw new ProjectError('A transcript path contains a symbolic link.')}
    rmSync(file)
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {throw error}
  }
}

export function projectRoutes(app: AgentRoutes, { pi, sessions, attachments }: RouteDeps, { activity, ownerSessions, rail }: SessionAccess) {
  const { hosts, projects, trust } = pi

  app.get(paths.projects, (c) => jsonCached(c.req.raw, { root: projects.root, projects: projects.list() }))

  function fileRoot(id: string, owner: string) {
    try {
      const { path } = projects.resolve(id)
      activity.assertAvailable(path)
      if (sessions.hasForeignSessions(path, owner)) {throw new ApiError(403, 'not-owner', 'This project contains another account’s sessions.')}
      return path
    } catch (error) {
      if (error instanceof ProjectError) {throw new ApiError(404, 'invalid-project', 'Project not found.')}
      throw error
    }
  }

  app.on(['GET', 'PATCH'], ['/api/projects/:projectId/memory', '/api/projects/:projectId/default-count'], async c => {
    c.header('cache-control', 'private, no-store')
    assertNoQuery(c)
    const binding = c.req.header(memoryPageHeader)
    if (!binding) {throw new ApiError(403, 'not-owner', 'Open project memory from a signed-in page.')}
    const count = c.req.path.endsWith('/default-count')
    if (count && c.req.method !== 'GET') {return c.notFound()}
    const change = c.req.method === 'PATCH' ? await readJson(c, 'Confirm a project memory change.') : undefined
    const id = c.req.param('projectId')
    if (!id || id === '.' || id === 'all') {throw new ApiError(400, 'invalid-project', 'Select one project.')}
    const owner = ownerSessions(c).userId
    const cwd = fileRoot(id, owner)
    activity.use(c.req.raw, cwd)
    try {
      const trusted = await trust.allowsMemory(cwd).catch(() => {
        throw new ApiError(503, 'unavailable', 'Cannot check project trust. Check the trust store and try again.')
      })
      if (!trusted) {
        if (change) {throw new ApiError(409, 'trust-required', 'Check project trust before changing memory.')}
        return c.json({ status: 'untrusted' })
      }
      if (c.req.raw.signal.aborted || fileRoot(id, owner) !== cwd) {throw new ApiError(409, 'invalid-project', 'Reopen the selected project.')}
      const project = sessions.ownerProject(owner, cwd)
      if (count) {return c.json({ status: 'available', count: project.defaultCount() })}
      return c.json(projectMemoryResult(pi.memory, project, pi.redact, binding, change))
    } finally {activity.done(c.req.raw)}
  })

  app.get('/api/projects/:projectId/preview', async c => {
    const root = fileRoot(c.req.param('projectId'), ownerSessions(c).userId)
    const query = new URL(c.req.url).searchParams
    const path = query.get('path')
    if (query.size !== 1 || !path) {throw new ApiError(400, 'invalid-query', 'Expected one file path.')}
    activity.use(c.req.raw, root)
    try { return await readPreview(root, path) } finally { activity.done(c.req.raw) }
  })

  app.get('/api/projects/:projectId/files', c => {
    const root = fileRoot(c.req.param('projectId'), ownerSessions(c).userId)
    const query = new URL(c.req.url).searchParams
    if (query.size !== 1 || !(query.has('dir') || query.has('q'))) {throw new ApiError(400, 'invalid-query', 'Expected a directory or search query.')}
    try {
      const directory = query.get('dir')
      if (directory !== null) {return jsonCached(c.req.raw, { entries: listDirectory(root, directory) })}
      return jsonCached(c.req.raw, { files: listFiles(query.get('q') ?? '', { root }) })
    } catch (error) {
      if (error instanceof InvalidFileQueryError) {throw new ApiError(400, 'invalid-query', error.message)}
      throw error
    }
  })

  app.post(paths.projects, async (c) => {
    const { name } = await readJson(c, '{ "name": string }', 'invalid-project')
    if (typeof name !== 'string') {throw new ApiError(400, 'invalid-project', '"name" must be a project directory name.')}
    try {
      return c.json({ project: projects.create(name) }, 201)
    } catch (error) {
      if (error instanceof ProjectExistsError) {throw new ApiError(409, 'project-exists', error.message)}
      if (error instanceof ProjectError) {throw new ApiError(400, 'invalid-project', error.message)}
      throw error
    }
  })

  app.delete('/api/projects/:projectId', async (c) => {
    assertNoQuery(c)
    const owner = ownerSessions(c)
    try {
      const target = projects.prepareRemoval(c.req.param('projectId'), [pi.agentDir, attachments.root, ...(pi.protectedPaths ?? [])])
      await activity.deleting(target.path, async () => {
        if (sessions.hasForeignSessions(target.path, owner.userId)) {throw new ApiError(403, 'not-owner', 'This project contains another account\'s sessions.')}
        const rows = owner.list().filter(row => row.cwd === target.path)
        if (rows.some(row => hosts.unavailableForDeletion(row.id)) || sessions.runsInFlight().some(run => run.cwd === target.path)) {
          throw new ApiError(409, 'project-busy', 'Stop running work in this project before deleting it.')
        }
        await Promise.all(rows.map(row => hosts.stop(row.id)))
        const files = new Set(await projectTranscripts(target.path, pi.agentDir))
        for (const row of rows) {if (row.piSessionFile?.endsWith('.jsonl')) {files.add(row.piSessionFile)}}
        await trust.forget(target.path)
        target.verify()
        pi.memory?.forget(owner.userId, target.path)
        for (const file of files) {
          if (!sessions.transcriptUsedElsewhere(file, target.path)) {removeTranscript(file)}
        }
        for (const row of rows) {
          attachments.removeSession(row.id)
        }
        target.remove()
        sessions.forgetProject(target.path)
        for (const row of rows) {
          owner.delete(row.id)
          rail.changed(owner, row.id)
        }
      })
    } catch (error) {
      if (error instanceof ProjectError) {throw new ApiError(400, 'invalid-project', error.message)}
      throw error
    }
    return c.body(null, 204)
  })
}
