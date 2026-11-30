import type { JsonObject } from '@bangent/protocol'
export type { JsonObject } from '@bangent/protocol'

/** For values already decoded from JSON, only the container kind needs checking. */
export function isJsonObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
