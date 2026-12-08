import { dayFormat } from '../usage/usage-store'
import { ApiError, jsonCached } from '@bangent/internal/http'
import { userOf } from './context'
import type { AgentRoutes, RouteDeps } from './context'

export function usageRoutes(app: AgentRoutes, { pi, usage }: RouteDeps) {
  const { projects } = pi

  app.get('/api/usage', (c) => {
    const timeZone = c.req.query('tz') ?? 'UTC'
    try {
      dayFormat(timeZone)
    } catch {
      throw new ApiError(400, 'invalid-query', `${JSON.stringify(timeZone)} is not an IANA time zone, such as Asia/Shanghai.`)
    }
    return jsonCached(c.req.raw, usage.report(userOf(c), timeZone, (cwd) => projects.idOf(cwd)))
  })
}
