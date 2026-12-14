import { dirname, resolve } from 'node:path'
import { agentCredentials } from '@bangent/internal/agent-link'
import { defaultDatabasePath } from '@bangent/internal/database'
import { closeOnSignal } from '@bangent/internal/http'
import { createAgentApp } from './app'
import { AttachmentStore, defaultAttachmentsRoot } from './attachments/attachment-store'
import { startFollowUps } from './follow-ups/worker'
import { startPiService } from './service'
import { adoptEarlierSessions } from './sessions/legacy'
import { ntfyConfig, startNotifications } from './sessions/notifications'
import { resumeInterruptedRuns } from './sessions/resume-runs'
import { SessionStore } from './sessions/session-store'
import { trackUsage } from './usage/track-usage'
import { UsageStore } from './usage/usage-store'

const { authorization, platformKey } = agentCredentials()
delete process.env.BANGENT_AGENT_TOKEN
const notifications = ntfyConfig(process.env)
delete process.env.BANGENT_NTFY_URL
delete process.env.BANGENT_NTFY_TOKEN
const databasePath = defaultDatabasePath()
const dataDir = dirname(resolve(databasePath))
const pi = await startPiService({ dataDir, databasePath, env: { ...process.env, BANGENT_API_KEY: platformKey } })
const sessions = new SessionStore({ path: databasePath, notifications: notifications !== undefined })
const adopted = adoptEarlierSessions({ store: sessions, dataDir, workspaceRoot: pi.projects.root })
if (adopted) { process.stdout.write(`${adopted}\n`) }
const attachments = new AttachmentStore({ path: databasePath, root: defaultAttachmentsRoot() })
const usage = new UsageStore({ path: databasePath })
const app = createAgentApp({ authorization, pi, sessions, attachments, usage })
const tracked = trackUsage({ usage, hosts: pi.hosts })
const stopNotifications = notifications && startNotifications(sessions, notifications)
const resumed = resumeInterruptedRuns({ store: sessions, hosts: pi.hosts })
const stopFollowUps = startFollowUps(sessions, pi)
const rawPort = process.env.BANGENT_AGENT_PORT
const port = Number(rawPort ?? 3002)
if (!Number.isSafeInteger(port) || port <= 0 || port > 65_535) {throw new Error(`BANGENT_AGENT_PORT must be a TCP port, got "${rawPort}".`)}
const server = Bun.serve({ hostname: process.env.BANGENT_AGENT_HOST ?? '127.0.0.1', port, idleTimeout: 180, fetch: app.fetch })
process.stdout.write(`bangent agent listening on ${server.url}\n`)
closeOnSignal(server, { async close() {
  await Promise.all([resumed, tracked, stopNotifications?.(), stopFollowUps()])
  await pi.suspend()
  sessions.close()
  attachments.close()
  usage.close()
} })
