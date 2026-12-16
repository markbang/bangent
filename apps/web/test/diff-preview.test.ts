import { describe, expect, test } from 'bun:test'
import {
  diffFoldLimits,
  diffLineStats,
  diffPreview,
  diffPreviewLimits,
  foldDiffLines,
  isDiffBlock,
  leadingMetaCount,
} from '../src/chat/diff-preview'

function makeUnifiedDiff(bodyLines: number): Array<string> {
  return [
    'diff --git a/src/example.ts b/src/example.ts',
    'index 1111111..2222222 100644',
    '--- a/src/example.ts',
    '+++ b/src/example.ts',
    '@@ -1,4 +1,4 @@',
    ...Array.from({ length: bodyLines }, (_, i) => (i % 2 === 0 ? `-const old_${i} = ${i}` : `+const next_${i} = ${i}`)),
  ]
}

describe('diff detection and stats', () => {
  test('recognizes explicit diff/patch fences and unlabeled unified diffs', () => {
    expect(isDiffBlock('diff', '+added')).toBe(true)
    expect(isDiffBlock('PATCH', '-removed')).toBe(true)
    expect(isDiffBlock('', makeUnifiedDiff(2).join('\n'))).toBe(true)
    expect(isDiffBlock(undefined, '--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b')).toBe(true)
    expect(isDiffBlock('ts', '--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b')).toBe(false)
    expect(isDiffBlock('', 'const x = 1 + 2')).toBe(false)
  })

  test('counts added and removed lines without counting file headers', () => {
    const lines = makeUnifiedDiff(6)
    expect(diffLineStats(lines)).toEqual({ added: 3, removed: 3, total: 11 })
  })
})

describe('diff folding boundaries', () => {
  test('does not fold at or below the desktop total threshold and folds one line past it', () => {
    const exact = makeUnifiedDiff(diffFoldLimits.desktop.total - 5)
    expect(exact.length).toBe(diffFoldLimits.desktop.total)
    expect(foldDiffLines(exact, diffFoldLimits.desktop, false)).toEqual({
      lines: exact,
      foldable: false,
      hiddenCount: 0,
      totalCount: diffFoldLimits.desktop.total,
    })

    const oneOver = makeUnifiedDiff(diffFoldLimits.desktop.total - 4)
    expect(oneOver.length).toBe(diffFoldLimits.desktop.total + 1)
    expect(foldDiffLines(oneOver, diffFoldLimits.desktop, false)).toEqual({
      lines: oneOver.slice(0, diffFoldLimits.desktop.total),
      foldable: true,
      hiddenCount: 1,
      totalCount: diffFoldLimits.desktop.total + 1,
    })

    expect(foldDiffLines(oneOver, diffFoldLimits.desktop, true)).toEqual({
      lines: oneOver,
      foldable: true,
      hiddenCount: 0,
      totalCount: diffFoldLimits.desktop.total + 1,
    })
  })

  test('header-like SQL deletions after a hunk count toward the compact body limit', () => {
    const lines = [...makeUnifiedDiff(0), ...Array.from({ length: 12 }, (_, i) => `--- note ${i}`)]
    expect(foldDiffLines(lines, diffPreviewLimits.compact, false).hiddenCount).toBe(4)
  })

  test('compact body limit preserves all leading metadata lines plus body quota', () => {
    const exactCompact = makeUnifiedDiff(diffFoldLimits.compact.body)
    expect(leadingMetaCount(exactCompact)).toBe(5)
    expect(foldDiffLines(exactCompact, diffFoldLimits.compact, false)).toEqual({
      lines: exactCompact,
      foldable: false,
      hiddenCount: 0,
      totalCount: 5 + diffFoldLimits.compact.body,
    })

    const largeCompact = makeUnifiedDiff(diffFoldLimits.compact.body + 12)
    const collapsed = foldDiffLines(largeCompact, diffFoldLimits.compact, false)
    expect(collapsed.foldable).toBe(true)
    expect(collapsed.lines.length).toBe(5 + diffFoldLimits.compact.body)
    expect(collapsed.hiddenCount).toBe(12)
    expect(collapsed.totalCount).toBe(largeCompact.length)

    const expanded = foldDiffLines(largeCompact, diffFoldLimits.compact, true)
    expect(expanded.foldable).toBe(true)
    expect(expanded.lines.length).toBe(largeCompact.length)
    expect(expanded.hiddenCount).toBe(0)
  })

  test('diffPreview keeps compatibility with DiffView limits', () => {
    const lines = makeUnifiedDiff(35)
    const preview = diffPreview(lines, diffPreviewLimits.desktop)
    expect(preview.truncated).toBe(true)
    expect(preview.lines.length).toBe(diffPreviewLimits.desktop.total)
  })
})
