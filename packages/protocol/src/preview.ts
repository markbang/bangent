/** Types read by extension: pages, their stylesheets and images. Any other file opens as text unless it is binary. */
const types = new Map(Object.entries({ html: 'text/html', htm: 'text/html', css: 'text/css', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }))

// These directories can also hold credentials and private chat history. Only enter known resources.
const piResources = {
  folder: new Set(['skills', 'prompts', 'extensions', 'themes']),
  file: new Set(['AGENTS.md', 'AGENTS.override.md', 'CLAUDE.md', 'SYSTEM.md', 'APPEND_SYSTEM.md', 'settings.json']),
}
const resources = new Map([
  ['.pi', { folder: new Set([...piResources.folder, 'agent']), file: piResources.file }],
  ['.agents', { folder: new Set(['skills']), file: new Set(['AGENTS.md']) }],
  ['.claude', { folder: new Set(['commands', 'skills', 'agents', 'rules', 'hooks', 'output-styles']), file: new Set(['CLAUDE.md', 'settings.json']) }],
  ['.vscode', { folder: new Set<string>(), file: new Set(['extensions.json', 'launch.json', 'settings.json', 'tasks.json']) }],
])
const dotFiles = new Set(['.gitignore', '.gitattributes', '.dockerignore', '.editorconfig', '.prettierignore', '.eslintignore'])
const credentials = /^(?:auth|credentials?|secrets?|tokens?|web-search|client[_-]secret|service[_-]account|id_(?:rsa|dsa|ecdsa|ed25519))(?:[._-]|$)|\.(?:pem|key|p8|p12|pfx|ppk|jks)$/i

/** Shared by tree, search, mentions and preview. Check the full path, including every hidden ancestor. */
export function isViewerPath(path: string, kind: 'file' | 'folder'): boolean {
  if (!path || path.length > 4096 || /[\p{Cc}\p{Cs}\\:]/u.test(path)) {return false}
  const parts = path.split('/')
  let inConfig = false
  for (const [index, name] of parts.entries()) {
    if (!name || name === '.' || name === '..') {return false}
    const type = index < parts.length - 1 ? 'folder' : kind
    if (inConfig) {
      const parent = parts[index - 1]
      const allowed = parent === 'agent' && parts[index - 2] === '.pi' ? piResources : resources.get(parent)
      if (allowed && !allowed[type].has(name)) {return false}
      if (credentials.test(name) || /^(?:models\.json|settings\.local\.json|history\.jsonl)$/i.test(name)) {return false}
    }
    if (name.startsWith('.')) {
      if (type === 'folder' ? name !== '.github' && !resources.has(name) : !dotFiles.has(name)) {return false}
      inConfig = true
    }
  }
  return true
}

export function isPreviewPath(path: string): boolean {
  return isViewerPath(path, 'file')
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
