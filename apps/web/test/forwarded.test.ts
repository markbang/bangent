import { describe, expect, test } from 'bun:test'
import { publicRequest, publicUrl } from '../server/forwarded'

const at = (headers: Record<string, string>, url = 'http://bangent:3000/s/abc?x=1') => new Request(url, { headers })

describe('public request URL behind a reverse proxy', () => {
  test('Traefik behind Cloudflare: https on the public host, default port dropped', () => {
    const url = publicUrl(at({ 'x-forwarded-proto': 'https', 'x-forwarded-host': 'chat.example.com', 'x-forwarded-port': '443' }))
    expect(url.href).toBe('https://chat.example.com/s/abc?x=1')
  })

  test('a non-default forwarded port is kept, and X-Forwarded-Port overrides a port in the host', () => {
    expect(publicUrl(at({ 'x-forwarded-proto': 'https', 'x-forwarded-host': 'chat.example.com:8443' })).href).toBe('https://chat.example.com:8443/s/abc?x=1')
    expect(publicUrl(at({ 'x-forwarded-proto': 'https', 'x-forwarded-host': 'chat.example.com:8443', 'x-forwarded-port': '9443' })).host).toBe('chat.example.com:9443')
  })

  test('the first value of a proxy chain wins', () => {
    expect(publicUrl(at({ 'x-forwarded-proto': 'https, http', 'x-forwarded-host': 'chat.example.com, bangent:3000' })).origin).toBe('https://chat.example.com')
  })

  test('without forwarded headers, or with malformed ones, the request is unchanged', () => {
    const plain = at({})
    expect(publicRequest(plain)).toBe(plain)
    const bad = at({ 'x-forwarded-proto': 'gopher', 'x-forwarded-host': 'evil.com/path', 'x-forwarded-port': '99999' })
    expect(publicRequest(bad)).toBe(bad)
  })

  test('a rewritten request keeps its method, headers and body', async () => {
    const request = new Request('http://bangent:3000/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'chat.example.com' },
      body: '{"id":"s1"}',
    })
    const rewritten = publicRequest(request)
    expect(rewritten.url).toBe('https://chat.example.com/api/chat')
    expect(rewritten.method).toBe('POST')
    expect(rewritten.headers.get('content-type')).toBe('application/json')
    expect(await rewritten.text()).toBe('{"id":"s1"}')
  })
})
