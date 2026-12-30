import type { SessionListEntry, SessionSummary } from '@bangent/protocol';
import type { DeletedSessions } from '../sessions/deleted-sessions'
import type { Context, Hono } from 'hono';
import type { AttachmentStore } from '../attachments/attachment-store';
import { LiveSessionError } from '../pi/live-session';
import type { FirstMemory } from '../pi/first-memory'
import type { LiveSession } from '../pi/live-session';
import { ProjectActivity } from '../projects/project-activity'
import type { PiService } from '../service'
import { sessionListStream } from '../sessions/list-stream'
import type { OwnerSessions, SessionRow, SessionStore } from '../sessions/session-store'
import type { UsageStore } from '../usage/usage-store'
import { ApiError } from '@bangent/internal/http'

export type AgentEnv = { Variables: { owner: string; firstMemory?: FirstMemory | undefined } }

export type AgentRoutes = Hono<AgentEnv>

export type RouteDeps = {
  pi: PiService
  sessions: SessionStore
  attachments: AttachmentStore
  usage: UsageStore
  heartbeatMs: number
  sseQueueLimit: number
  deleted: DeletedSessions
}

export const sessionIdPattern = /^[A-Za-z0-9_-]{1,80}$/

/** The `:id` of a session route, checked before it reaches a query. */
export function sessionIdOf(c: Context<AgentEnv>): string {
  const id = c.req.param('id') ?? ''
  if (!sessionIdPattern.test(id)) {throw new ApiError(400, 'invalid-session-id', `Session id ${JSON.stringify(id)} must match ${sessionIdPattern.source}.`)}
  return id
}
export const requestIdPattern = /^[A-Za-z0-9_.:-]{1,128}$/
export const maxDraftLength = 100_000

export const userOf = (c: Context<AgentEnv>) => c.get('owner')

export const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

const specOf = (row: SessionRow) => ({ cwd: row.cwd, ...(row.piSessionFile && { sessionFile: row.piSessionFile }) })

/** Pi refused what was asked, or is busy; its own words go back. */
export async function piCall<T>(call: () => T | Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (error) {
    if (error instanceof LiveSessionError) {throw new ApiError(409, 'pi-refused', error.message)}
    throw error
  }
}

/** What every session route needs: the owner's rows, their Pi, the rail and the projects in use. */
export function sessionAccess({ pi, sessions, heartbeatMs }: RouteDeps) {
  const { hosts, projects, trust } = pi
  const activity = new ProjectActivity()

  const ownerSessions = (c: Context<AgentEnv>): OwnerSessions => sessions.forOwner(userOf(c))

  const summary = (row: SessionRow): SessionSummary => ({ id: row.id, title: row.title, project: projects.idOf(row.cwd), ...(row.archived && { archived: true }), ...(row.shared && { shared: true }) })

  function listEntry(row: SessionRow): SessionListEntry {
    const live = hosts.get(row.id)
    return {
      ...summary(row), hasMessages: row.hasMessages, updatedAt: row.updatedAt, running: live?.active ?? false,
      ...(live?.view.dialogs.length && { waiting: true }),
      ...(row.result && { result: row.result }),
    }
  }
  const rail = sessionListStream(listEntry, heartbeatMs)
  hosts.onActivityChange = (id) => {
    const owner = sessions.ownerOf(id)
    if (owner) {rail.changed(owner, id)}
  }

  function rowOf(c: Context<AgentEnv>): SessionRow {
    const id = sessionIdOf(c)
    const row = ownerSessions(c).get(id)
    if (!row) {throw new ApiError(404, 'session-not-found', `No session ${id}.`)}
    activity.use(c.req.raw, row.cwd)
    return row
  }

  /** The session's Pi, started if needed; the session keeps the file Pi named, so the next Pi resumes it. */
  async function ensure(c: Context<AgentEnv>, row: SessionRow): Promise<LiveSession> {
    const live = await hosts.ensure(row.id, { ...specOf(row), followUps: sessions.followUps, brief: sessions.projectBrief(row.id, row.cwd) })
    if (live.sessionFile && live.sessionFile !== row.piSessionFile) {sessions.setPiSessionFile(row.id, live.sessionFile)}
    return live
  }

  /** `ensure`, after asking about trust: a project with trust-gated files and no decision is asked about first. */
  async function hostOf(c: Context<AgentEnv>, row: SessionRow): Promise<LiveSession> {
    if (!hosts.get(row.id) && (await trust.question(row.cwd))) {throw new ApiError(409, 'trust-required', `Decide whether Pi may load the project files of ${row.cwd} first.`)}
    try {
      return await ensure(c, row)
    } catch (error) {
      throw new ApiError(503, 'pi-unavailable', message(error))
    }
  }

  /** The session's Pi only if it is up: answering a dialog or stopping never starts one. */
  const liveOf = (row: SessionRow) => hosts.get(row.id)

  return { activity, ownerSessions, summary, listEntry, rail, rowOf, ensure, hostOf, liveOf }
}

export type SessionAccess = ReturnType<typeof sessionAccess>
