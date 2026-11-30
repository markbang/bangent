/** Types read by extension: pages, their stylesheets and images. Any other file opens as text unless it is binary. */
const types = new Map(Object.entries({ html: 'text/html', htm: 'text/html', css: 'text/css', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }))

/** A path the viewer may open: relative to the project, without `..`, hidden segments or control characters. */
export function isPreviewPath(path: string): boolean {
  if (path === '' || path.length > 4096) {return false}
  for (const char of path) {
    if (char < ' ' || char === '\\' || char === ':') {return false}
  }
  return path.split('/').every((part) => part !== '' && !part.startsWith('.'))
}

export function previewType(path: string): string | undefined {
  if (!isPreviewPath(path)) {return undefined}
  return types.get(/\.([a-z]+)$/i.exec(path)?.[1]?.toLowerCase() ?? '')
}

export const previewFileLimit = 10 * 1024 * 1024
/** Text beyond this is not worth reading in a side panel. */
export const previewTextLimit = 1024 * 1024

/** Paths one `files/check` request may ask about. */
export const maxFileChecks = 200

export type FileCheckBody = { paths: Array<string> }
