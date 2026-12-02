import { basename, resolve } from 'node:path'
import { Type } from 'typebox'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

const endpoint = 'https://tmpfiles.org/api/v1/upload'
const maxBytes = 100 * 1024 * 1024
const minExpire = 60
const maxExpire = 172_800
const defaultExpire = 3600

export interface UploadOptions {
  /** Bytes of a file the agent's tools can see; in a hosted Chat that is the sandbox's filesystem. */
  readFile: (path: string) => Promise<Uint8Array>
  fetch?: (url: string, init: RequestInit) => Promise<Response>
}

const parameters = Type.Object({
  path: Type.String({ description: 'File to upload, absolute or relative to the working directory.' }),
  expire: Type.Optional(Type.Integer({ minimum: minExpire, maximum: maxExpire, description: `Seconds until the file is deleted (default ${defaultExpire}).` })),
}, { additionalProperties: false })

const directPrefix = 'https://tmpfiles.org/dl/'

/**
 * tmpfiles.org serves the bytes only from the signed link on the file's page (`/dl/<expiry>.<token>/<id>/<name>`); the plain
 * `/dl/<id>/<name>` redirects back to the page. The signature ends with the file, so the link lives as long as it does.
 */
async function directLink(page: string, fetch: NonNullable<UploadOptions['fetch']>, signal: AbortSignal | undefined): Promise<string | undefined> {
  try {
    const html = await (await fetch(page, { redirect: 'error', ...(signal && { signal }) })).text()
    const href = /<a[^>]*class="download"[^>]*href="([^"]+)"/.exec(html)?.[1]
    return href?.startsWith(directPrefix) ? href : undefined
  } catch {
    return undefined
  }
}

/** Uploads `path` (relative to `cwd`) and returns the direct `url` of its bytes. */
export async function uploadFile({ readFile, fetch = globalThis.fetch }: UploadOptions, { path, cwd, expire = defaultExpire, signal }: { path: string; cwd: string; expire?: number; signal?: AbortSignal }) {
  const file = resolve(cwd, path)
  let bytes: Uint8Array
  try {
    bytes = await readFile(file)
  } catch (error) {
    throw new Error(`Cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
  if (bytes.byteLength === 0) {throw new Error(`${file} is empty.`)}
  if (bytes.byteLength > maxBytes) {throw new Error(`${file} is ${bytes.byteLength} bytes; tmpfiles.org accepts at most ${maxBytes}.`)}

  const form = new FormData()
  form.set('file', new Blob([bytes.slice()]), basename(file))
  form.set('expire', String(expire))
  const response = await fetch(endpoint, { method: 'POST', body: form, redirect: 'error', ...(signal && { signal }) })
  const body: unknown = await response.json().catch(() => undefined)
  const url = typeof body === 'object' && body !== null && 'data' in body && typeof body.data === 'object' && body.data !== null && 'url' in body.data ? body.data.url : undefined
  if (!response.ok || typeof url !== 'string') {
    throw new Error(`tmpfiles.org upload failed (${response.status}); try again later or share the file another way.`)
  }
  const direct = await directLink(url, fetch, signal)
  if (!direct) {throw new Error(`Uploaded, but tmpfiles.org's page ${url} offers no direct link; share that page instead.`)}
  return { url: direct, expiresInSeconds: expire, bytes: bytes.byteLength }
}

export function createUploadExtension(options: UploadOptions) {
  return (pi: ExtensionAPI) => pi.registerTool({
    name: 'upload', label: 'upload', parameters,
    description: 'Upload one file to tmpfiles.org and return a direct link to the file. The link is public to anyone who has it, and the file is deleted after `expire` seconds (default 1 hour, at most 2 days). Maximum 100 MB.',
    promptSnippet: 'Upload a file to tmpfiles.org and get a temporary direct link.',
    promptGuidelines: ['Use upload to hand a produced file to the user as a link. Upload only files meant to be shared: the link is public, so never upload secrets or credentials.'],
    async execute(_callId, { path, expire }, signal, _onUpdate, ctx) {
      const result = await uploadFile(options, { path, cwd: ctx.cwd, ...(expire !== undefined && { expire }), ...(signal && { signal }) })
      return { content: [{ type: 'text', text: JSON.stringify(result) }], details: {} }
    },
  })
}
