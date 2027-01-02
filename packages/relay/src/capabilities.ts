import type { Profile } from './wire'

// Increment an entry only for backward-compatible additions. Breaking changes use a new name.
export type Capabilities = Record<string, number>
export type Runtime = {
  protocol: number
  version: string
  launcher?: string
  build: 'aot' | 'js' | 'standalone'
  channel: 'stable' | 'preview' | 'manual' | 'pinned'
  capabilities: Capabilities
}
export function validCapabilities(value: unknown): value is Capabilities {
  if (!value || typeof value !== 'object' || Array.isArray(value)) { return false }
  const entries = Object.entries(value)
  return entries.length <= 64 && entries.every(([key, version]) => /^[a-z][a-z0-9.-]{1,47}$/.test(key)
    && typeof version === 'number' && Number.isSafeInteger(version) && version > 0 && version <= 65_535)
}
export function advertised(profile: Profile, batch: boolean, manifest: boolean): Capabilities {
  const result: Capabilities = {}
  result['fs.sync'] = manifest ? 2 : 1
  result[`exec.${profile.executor ?? 'docker'}`] = 1
  result['task.exec'] = 1
  if (profile.slots === null || (profile.slots ?? 1) > 1) { result['exec.concurrent'] = 1 }
  if (profile.environment) { result['exec.environment'] = 1 }
  if (profile.piHome) { result['home.mount'] = 1 }
  if (profile.gpu) { result['exec.gpu'] = 1 }
  if (batch) { result['fs.batch'] = 1 }
  for (const share of profile.storage) { result[`storage.${share.kind}`] = 1 }
  return Object.fromEntries(Object.entries(result))
}
export function negotiate(profile: Profile, batch: boolean, manifest: boolean): Runtime | undefined {
  const runtime = profile.runtime
  if (runtime === undefined) { return }
  const version = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/
  if (!runtime || runtime.protocol !== 1 || typeof runtime.version !== 'string' || !version.test(runtime.version)
    || (runtime.launcher !== undefined && (typeof runtime.launcher !== 'string' || !version.test(runtime.launcher)))
    || !['aot', 'js', 'standalone'].includes(runtime.build) || !['stable', 'manual', 'preview', 'pinned'].includes(runtime.channel)
    || !validCapabilities(runtime.capabilities)) { throw new Error('Incompatible node protocol') }
  // Old flag fields still bound executable authority. Do not accept arbitrary telemetry labels or profile properties.
  const allowed = { ...advertised(profile, batch, manifest), 'metrics.system': 1, 'metrics.process': 1, 'runtime.drain': 1 }
  const capabilities: Capabilities = {}
  for (const [key, ceiling] of Object.entries(allowed)) {
    const offered = runtime.capabilities[key]
    if (offered && ceiling) { capabilities[key] = Math.min(ceiling, offered) }
  }
  if (!capabilities['task.exec'] || !capabilities['fs.sync'] || !capabilities[`exec.${profile.executor}`]) { throw new Error('Missing core capabilities') }
  return { protocol: 1, version: runtime.version, launcher: runtime.launcher, build: runtime.build, channel: runtime.channel, capabilities }
}
export function matches(available: Capabilities, needs: Capabilities): boolean {
  return Object.entries(needs).every(([key, version]) => Object.hasOwn(available, key) && available[key] >= version)
}
