/** Types the static viewer can read. CSS is a dependency, not a selectable document. */
const types = new Map(Object.entries({ html: 'text/html', htm: 'text/html', css: 'text/css', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }))

export function previewType(path: string): string | undefined {
  if (!path || path.length > 4096 || /[\\:\x00-\x1f]/.test(path) || path.split('/').some((part) => !part || part.startsWith('.'))) return undefined
  return types.get(/\.([a-z]+)$/i.exec(path)?.[1]?.toLowerCase() ?? '')
}

export const previewFileLimit = 10 * 1024 * 1024
