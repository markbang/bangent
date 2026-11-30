export type DiffPreviewLimit = { total: number } | { body: number }

export const diffPreviewLimits = {
  desktop: { total: 30 },
  compact: { body: 8 },
} as const satisfies Record<string, DiffPreviewLimit>

const metaLine = /^(diff |index |--- |\+\+\+ |@@)/

/** Leading diff metadata lines (`diff`, `index`, `---`, `+++`, `@@`). */
export function leadingMetaCount(lines: ReadonlyArray<string>): number {
  let count = 0
  while (count < lines.length && metaLine.test(lines[count])) {count++}
  return count
}

/** A body limit keeps every leading metadata line and then that many body lines. */
export function diffPreview(lines: ReadonlyArray<string>, limit: DiffPreviewLimit): { lines: ReadonlyArray<string>; truncated: boolean } {
  const length = 'total' in limit ? limit.total : leadingMetaCount(lines) + limit.body
  return lines.length > length ? { lines: lines.slice(0, length), truncated: true } : { lines, truncated: false }
}
