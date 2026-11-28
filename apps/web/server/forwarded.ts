const hostPattern = /^(?:[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/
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
  if (proto === 'http' || proto === 'https') url.protocol = `${proto}:`
  const host = first(request, 'x-forwarded-host')
  if (host !== undefined && hostPattern.test(host)) {
    // The URL host setter keeps the old port when the new host names none.
    url.port = ''
    url.host = host
  }
  const port = first(request, 'x-forwarded-port')
  if (port !== undefined && portPattern.test(port) && Number(port) <= 65535) url.port = port
  return url
}

/** `request` at its public URL; the same object when the proxy changed nothing. */
export function publicRequest(request: Request): Request {
  const url = publicUrl(request)
  return url.href === request.url ? request : new Request(url, request)
}
