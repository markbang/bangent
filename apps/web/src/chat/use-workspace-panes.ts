import { size } from '@bangent/ui/tokens.stylex'
import { useState, useSyncExternalStore } from 'react'

const narrow = '(width < 70rem)'
function watchWidth(change: () => void) {
  const media = matchMedia(narrow)
  media.addEventListener('change', change)
  return () => media.removeEventListener('change', change)
}

/** The split control reports percentages of each independent group, not viewport pixels. */
function useWidth(key: string, initial: `${number}px`) {
  const [width, setWidth] = useState<number | `${number}px`>(() => {
    try {
      const saved = Number(localStorage.getItem(key))
      if (saved > 0 && saved < 100) {return saved}
    } catch { /* Storage is optional. */ }
    return initial
  })
  function commit(value: number) {
    if (!(value > 0 && value < 100)) {return}
    setWidth(value)
    try {localStorage.setItem(key, String(value))} catch { /* Keep the in-memory size. */ }
  }
  return [width, commit] as const
}

export function useWorkspacePanes(files: boolean) {
  const [railSize, setRailSize] = useWidth('bangent.sessionsWidth', size.sessionRail)
  const [fileSize, setFileSize] = useWidth('bangent.filesWidth', size.filesPane)
  const compact = useSyncExternalStore(watchWidth, () => matchMedia(narrow).matches, () => false)
  const [folded, setFolded] = useState(false)
  const [override, setOverride] = useState(false)
  const autoFold = compact && files
  if (!autoFold && override) {setOverride(false)}
  const collapsed = folded || (autoFold && !override)
  function setCollapsed(next: boolean) {
    setOverride(!next && autoFold)
    setFolded(next)
  }
  return { railSize, setRailSize, fileSize, setFileSize, collapsed, setCollapsed }
}
