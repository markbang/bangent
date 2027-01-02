import type { JsonObject } from './json'

/** Names are capabilities, never module specifiers. No workspace file is imported by the Worker. */
export const piAdapters = ['pi-web-access', 'pi-background-tasks', 'billion-context'] as const
export type PiAdapter = typeof piAdapters[number]
export type PiSwitches = Partial<Record<PiAdapter, boolean>>
export type PiScope = {
  home?: string
  trusted: boolean
  mount: boolean
}
export type PiFiles = {
  files: Array<{ path: string; text: string; hash: string }>
  skipped: Array<string>
  extensions: Array<string>
}
export type PiPreferences = PiScope & {
  project?: string
  revision: string
  hash: string
  inherited: PiSwitches
  switches: PiSwitches
  skipped: Array<string>
  detected: Array<string>
  invalid: boolean
}
export type PiChange = { revision: string } & (
  | { home: string | null }
  | { mount: boolean }
  | { project: string; trusted: boolean }
  | { project?: string; adapter: PiAdapter; enabled: boolean | null; hash: string }
)
export function piSwitches(settings: JsonObject, files: Array<string> = []): PiSwitches {
  const flags = settings.bangentExtensions
  const output: PiSwitches = {}
  const packages = Array.isArray(settings.packages) ? settings.packages : []
  for (const name of piAdapters) {
    const installed = files.some(file => {
      const entry = file.replace(/^\.pi\/(?:agent\/)?extensions\//, '')
      return entry === `${name}/package.json` || entry.replace(/(?:\/index)?\.[cm]?[jt]s$/, '') === name
    })
    if (installed || packages.some(source => typeof source === 'string' && (source === `npm:${name}` || source.startsWith(`npm:${name}@`)))) {output[name] = true}
    if (isDictionary(flags)) {
      const value = flags[name]
      if (typeof value === 'boolean') {output[name] = value}
      if (value === null) {delete output[name]}
    }
  }
  return output
}
function isDictionary(value: unknown): value is JsonObject {return !!value && typeof value === 'object' && !Array.isArray(value)}
export function piConfig(text = '{}'): JsonObject | undefined {
  try {
    const value: unknown = JSON.parse(text)
    if (isDictionary(value)) {return value}
  } catch { /* The editor must not replace unreadable settings. */ }
  return undefined
}
