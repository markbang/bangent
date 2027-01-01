export const chunkSize = 1024 * 1024
export type Entry = { path: string; hash: string; size: number; executable?: boolean }
export type Storage = { id: string; kind: 'volume'; quotaBytes: number; readOnly: false }
  | { id: string; kind: 'directory'; readOnly: boolean }
export type Profile = { name: string; platform: string; arch: string; executor?: 'host' | 'docker'; gpu: boolean; storage: Array<Storage> }
export type Selection = { nodeId: string | null; gpu: boolean; storage: Array<string> }
export type RunInput = { project: string; jobId: string; command: string; nodeId?: string; gpu?: boolean }
export type Job = {
  jobId: string
  project: string
  nodeId: string
  state: 'starting' | 'running' | 'stopping' | 'succeeded' | 'failed' | 'stopped' | 'interrupted'
  createdAt: number
  updatedAt: number
  exitCode: number | null
  error?: string
}
export type Volume = {
  nodeId: string
  storage: string
  project: string
  path: string
  op: 'read' | 'write' | 'delete'
  offset?: number
  final?: boolean
  data?: Uint8Array
}
export type VolumeRequest = Omit<Volume, 'data'> & { data?: string }
export type Launch = {
  type: 'launch'
  jobId: string
  project: string
  gpu: boolean
  storage: Array<string>
  files: Array<Entry>
  command: string
}
export type Operation =
  | { type: 'read'; path: string; offset: number }
  | { type: 'stage'; path: string; offset: number; data: string }
  | { type: 'output'; text: string; reset?: boolean }
  | { type: 'finish'; exitCode: number; changes: Array<Entry>; removed: Array<string> }
  | { type: 'fail'; reason: 'files' | 'storage' | 'sandbox' | 'lost' | 'stopped' }
export type Call = Operation & { jobId: string; seq: number }
export type MachineMessage = Call | { type: 'hello'; profile: Profile }
  | { type: 'volumeResult'; id: string; data?: string; error?: string }
export type RelayMessage = Launch
  | { type: 'welcome'; active: { jobId: string; seq: number; stopping: boolean } | null }
  | { type: 'stop'; jobId: string }
  | { type: 'reply'; jobId: string; seq: number; data?: string; error?: string }
  | { type: 'volume'; id: string; request: VolumeRequest }

export function storageId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/.test(id)
}

export function encode(data: Uint8Array): string {
  let text = ''
  for (let i = 0; i < data.length; i += 16_384) {
    text += String.fromCharCode(...data.subarray(i, i + 16_384))
  }
  return btoa(text)
}

export function decode(data: string): Uint8Array {
  if (typeof data !== 'string' || data.length > 4 * Math.ceil(chunkSize / 3)) { throw new Error('Chunk too large') }
  const binary = atob(data)
  if (binary.length > chunkSize) { throw new Error('Chunk too large') }
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) { bytes[index] = binary.charCodeAt(index) }
  return bytes
}
