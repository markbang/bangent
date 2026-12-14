import type { RecentEdit } from '@bangent/sdk'

export function recentRows(edits: ReadonlyArray<RecentEdit> | undefined, session: string) {
  return edits?.slice(0, 4).map(({ path, sessionId, title }) => {
    const slash = path.lastIndexOf('/')
    return {
      path,
      name: path.slice(slash + 1),
      parent: slash < 0 ? '' : path.slice(0, slash),
      source: sessionId === session ? null : { sessionId, title },
    }
  }) ?? []
}
