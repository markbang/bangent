import { maxFileChecks } from '@bangent/protocol';
import { InvalidFileQueryError, listDirectory, listFiles } from '../files/list-files'
import { recentEdits } from '../files/recent-edits'
import { previewable, readPreview } from '../files/preview'
import { ApiError, jsonCached, readJson } from '@bangent/internal/http'
import type { AgentRoutes, SessionAccess } from './context'

export function fileRoutes(app: AgentRoutes, { rowOf, ownerSessions }: SessionAccess) {
  app.get('/api/sessions/:id/preview', (c) => readPreview(rowOf(c).cwd, c.req.query('path') ?? ''))

  app.post('/api/sessions/:id/files/check', async (c) => {
    const row = rowOf(c)
    const shape = `{ "paths": string[] } with at most ${maxFileChecks} paths`
    const { paths: asked } = await readJson(c, shape, 'invalid-query')
    if (!Array.isArray(asked) || asked.length > maxFileChecks || !asked.every((path) => typeof path === 'string')) {throw new ApiError(400, 'invalid-query', `Body must be JSON: ${shape}.`)}
    return c.json({ files: await previewable(row.cwd, asked) })
  })

  app.get('/api/sessions/:id/files', async (c) => {
    const row = rowOf(c)
    try {
      const directory = c.req.query('dir')
      if (directory === '' && c.req.query('recent') === '1') {
        const entries = listDirectory(row.cwd, directory)
        const recent = await recentEdits(ownerSessions(c), row)
        return jsonCached(c.req.raw, { entries, recent }, 'private, no-store')
      }
      if (directory !== undefined) {return jsonCached(c.req.raw, { entries: listDirectory(row.cwd, directory) })}
      return jsonCached(c.req.raw, { files: listFiles(c.req.query('q') ?? '', { root: row.cwd }) })
    } catch (error) {
      if (error instanceof InvalidFileQueryError) {throw new ApiError(400, 'invalid-query', error.message)}
      throw error
    }
  })
}
