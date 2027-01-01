import type { ProviderApi } from './settings'
import { providerApis } from './settings'

export const isProviderApi = (value: unknown): value is ProviderApi => providerApis.some((api) => value === api)

/** A versioned HTTPS base, never a URL carrying credentials or an individual operation. */
export function providerBase(input: string) {
  const raw = input.trim()
  if (raw.length > 1024 || !/^https:\/\//i.test(raw) || /[\s?#\\]/.test(raw)) {
    return
  }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return
  }
  if (
    url.username ||
    url.password ||
    !url.hostname.includes('.') ||
    /(?:^|\.)(?:localhost|local|internal)\.?$|^\d+\.\d+\.\d+\.\d+$/.test(url.hostname) ||
    /\/(?:chat\/completions|responses|messages|models)\/*$/i.test(url.pathname)
  ) {
    return
  }
  return url.href.replace(/\/+$/, '')
}

export const validProviderModel = (id: unknown): id is string =>
  typeof id === 'string' &&
  /^[\p{L}\p{N}][\p{L}\p{N}_.:@+~/-]{0,199}$/u.test(id) &&
  !id.split('/').some((part) => !part || part === '.' || part === '..')

const reserved = new Set([
  'authorization',
  'connection',
  'content-length',
  'content-type',
  'cookie',
  'expect',
  'forwarded',
  'host',
  'origin',
  'referer',
  'set-cookie',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'x-api-key',
  'x-goog-api-key',
  'constructor',
  'prototype',
])
export const validProviderHeader = (name: string) =>
  /^[a-z][a-z0-9-]{0,79}$/i.test(name) && !/^(?:cf-|sec-|proxy-|x-forwarded-)/i.test(name) && !reserved.has(name.toLowerCase())
