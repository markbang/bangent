const hostPattern = /^(?:[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/

/** An IPv4 or IPv6 literal: the shapes a proxy may append to `X-Forwarded-For`. */
function isAddress(value: string): boolean {
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(value)) {
    try { return new URL(`http://${value}`).hostname === value } catch { return false }
  }
  if (!value.includes(':')) {return false}
  try { new URL(`http://[${value}]`); return true } catch { return false }
}
const portPattern = /^\d{1,5}$/

/** The first value of a header a chain of proxies may have appended to. */
function first(request: Request, name: string): string | undefined {
  const value = request.headers.get(name)?.split(',')[0]?.trim()
  return value === '' ? undefined : value
}

/**
 * The URL the client asked for, from `X-Forwarded-Proto`, `X-Forwarded-Host` and `X-Forwarded-Port` set by a reverse proxy
 * such as Traefik. Malformed values are ignored, so a request without usable headers keeps the URL it arrived with.
 */
export function publicUrl(request: Request): URL {
  const url = new URL(request.url)
  const proto = first(request, 'x-forwarded-proto')?.toLowerCase()
  if (proto === 'http' || proto === 'https') {url.protocol = `${proto}:`}
  const host = first(request, 'x-forwarded-host')
  if (host !== undefined && hostPattern.test(host)) {
    // The URL host setter keeps the old port when the new host names none.
    url.port = ''
    url.host = host
  }
  const port = first(request, 'x-forwarded-port')
  if (port !== undefined && portPattern.test(port) && Number(port) <= 65_535) {url.port = port}
  return url
}

/** `request` at its public URL; the same object when the proxy changed nothing. */
export function publicRequest(request: Request): Request {
  const url = publicUrl(request)
  return url.href === request.url ? request : new Request(url, request)
}

const privatePeer = /^(?:::1|127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|f[cd][0-9a-f]{2}:|fe80:)/i

/**
 * The client a login attempt is counted against. Behind a proxy on a loopback or private address (Traefik in the compose
 * network), the last `X-Forwarded-For` entry, which that proxy appended; earlier entries are the client's own and ignored.
 * From any other peer, or when that entry is not an IP address, the peer itself counts.
 */
export function clientIpOf(request: Request, peer: string | undefined): string {
  const address = peer?.replace(/^::ffff:/i, '')
  if (address === undefined) {return 'unknown'}
  if (!privatePeer.test(address)) {return address}
  const last = request.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim()
  return last !== undefined && isAddress(last) ? last : address
}
