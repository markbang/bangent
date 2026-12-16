export type DiffPreviewLimit = { total: number } | { body: number }

export const diffPreviewLimits = {
  desktop: { total: 30 },
  compact: { body: 8 },
} as const satisfies Record<string, DiffPreviewLimit>

/** Default inline fold thresholds for fenced diff blocks inside the chat stream. */
export const diffFoldLimits = {
  desktop: { total: 18 },
  compact: { body: 8 },
} as const satisfies Record<string, DiffPreviewLimit>

const metaLine = /^(diff |index |--- |\+\+\+ |@@)/

/** Leading diff metadata lines (`diff`, `index`, `---`, `+++`, `@@`). */
export function leadingMetaCount(lines: ReadonlyArray<string>): number {
  let count = 0
  while (count < lines.length && metaLine.test(lines[count])) {
    count++
    if (lines[count - 1].startsWith('@@')) {break}
  }
  return count
}

/** A body limit keeps every leading metadata line and then that many body lines. */
export function diffPreview(lines: ReadonlyArray<string>, limit: DiffPreviewLimit): { lines: ReadonlyArray<string>; truncated: boolean } {
  const length = 'total' in limit ? limit.total : leadingMetaCount(lines) + limit.body
  return lines.length > length ? { lines: lines.slice(0, length), truncated: true } : { lines, truncated: false }
}

export interface FoldedDiff {
  lines: ReadonlyArray<string>
  foldable: boolean
  hiddenCount: number
  totalCount: number
}

export interface DiffLineStats {
  added: number
  removed: number
  total: number
}

/** Computes visible lines and fold state for a diff block. */
export function foldDiffLines(
  lines: ReadonlyArray<string>,
  limit: DiffPreviewLimit,
  expanded: boolean,
): FoldedDiff {
  const maxVisible = 'total' in limit ? limit.total : leadingMetaCount(lines) + limit.body
  const foldable = lines.length > maxVisible
  if (!foldable || expanded) {
    return { lines, foldable, hiddenCount: 0, totalCount: lines.length }
  }
  return {
    lines: lines.slice(0, maxVisible),
    foldable: true,
    hiddenCount: lines.length - maxVisible,
    totalCount: lines.length,
  }
}

/** Counts added and removed lines in a unified diff, excluding file headers. */
export function diffLineStats(lines: ReadonlyArray<string>): DiffLineStats {
  let added = 0
  let removed = 0
  for (const line of lines) {
    if (line.startsWith('+++') || line.startsWith('---')) {continue}
    if (line.startsWith('+')) {added++}
    else if (line.startsWith('-')) {removed++}
  }
  return { added, removed, total: lines.length }
}

/** True when a fenced block is explicitly marked diff/patch or starts like a unified diff. */
export function isDiffBlock(language: string | undefined, content: string): boolean {
  const normalized = (language ?? '').trim().toLowerCase()
  if (normalized === 'diff' || normalized === 'patch') {return true}
  if (normalized !== '') {return false}
  const head = content.split('\n', 8)
  if (head[0]?.startsWith('diff --git ')) {return true}
  const hasOld = head.some((line) => line.startsWith('--- '))
  const hasNew = head.some((line) => line.startsWith('+++ '))
  const hasHunk = head.some((line) => line.startsWith('@@ '))
  return hasOld && hasNew && hasHunk
}
