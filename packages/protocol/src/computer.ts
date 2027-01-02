import type { Project } from './sessions'

export type NodeSummary = {
  id: string; name: string; online: boolean; running: number; queued: number; version?: string
  metrics?: NodeSample
}
export type Device = {
  runtime?: {
    version: string; protocol: number; launcher?: string; build: string; channel: string
    capabilities: Record<string, number>
  }
  metrics?: NodeSample
  id: string
  name: string
  platform: string
  arch: string
  executor?: 'host' | 'docker'
  environment?: boolean
  piHome?: boolean
  gpu: boolean
  online: boolean
  busy: boolean
  slots?: number | null
  running?: number
  lastSeen: number
  storage: Array<
    { id: string; kind: 'directory'; readOnly: boolean } | { id: string; kind: 'volume'; quotaBytes: number; readOnly: false }
  >
}
export type DeviceChoice = { nodeId: string | null; gpu: boolean; storage: Array<string> }
export type Devices = {
  nodes: Array<Device>
  selection: DeviceChoice
  jobs: Array<{ jobId: string; nodeId: string; project: string; state: string; createdAt: number; exitCode: number | null }>
}
export type Pairing = { code: string; expiresAt: number }
export type Placement = { kind: 'cloud' } | { kind: 's3' } | { kind: 'volume'; nodeId: string; storage: string }
export type FileManifest = { version: number; files: Array<{ path: string; size: number; hash: string; location: Placement }> }
export type WorkspaceInfo = Project & {
  files: number
  bytes: number
  version: number
  busy: boolean
  stored: number
  tiers: Array<{ kind: Placement['kind']; node: string; storage: string; bytes: number }>
  revisions: Array<{ version: number; changed: number; removed: number; at: number }>
}
export type ComputerInfo = { projects: Array<WorkspaceInfo>; attachments: number; indexBytes: number; s3: boolean }
export type ProjectBrief = { revision: string; body: string }

export type ResourceSample = { at: number; cpu: number; used: number }
export type NodeSample = ResourceSample & { total: number; cores?: number }
export type NodeActivity = {
  jobId: string
  state: 'queued' | 'starting' | 'running' | 'stopping'
  node?: string
  online: boolean
  slots: number | null
  running: number
  position: number
  metrics?: NodeSample
  task?: ResourceSample
}
