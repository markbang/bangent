import { AwsClient } from 'aws4fetch'
import type { Env } from './env'

export type Destination = { kind: 'cloud' } | { kind: 's3' } | { kind: 'volume'; nodeId: string; storage: string }
export type VolumeCall = {
  nodeId: string
  storage: string
  project: string
  path: string
  op: 'read' | 'write' | 'delete'
  data?: Uint8Array
  offset?: number
  final?: boolean
}
export const s3Configured = (env: Env) =>
  !!(env.BANGENT_S3_URL && env.BANGENT_S3_REGION && env.BANGENT_S3_KEY && env.BANGENT_S3_SECRET)

export function destination(kind: unknown, nodeId?: unknown, storage?: unknown): Destination {
  if (kind === 'cloud' || kind === 's3') {
    return { kind }
  }
  if (kind === 'volume' && typeof nodeId === 'string' && nodeId && typeof storage === 'string' && storage) {
    return { kind, nodeId, storage }
  }
  throw new Error('Select a storage destination')
}

export class External {
  constructor(
    private env: Env,
    private project: string,
  ) {}

  private async s3(hash: string, method: 'GET' | 'PUT' | 'DELETE', data?: Uint8Array) {
    const {
      BANGENT_S3_URL: base,
      BANGENT_S3_REGION: region,
      BANGENT_S3_KEY: accessKeyId,
      BANGENT_S3_SECRET: secretAccessKey,
    } = this.env
    if (!base || !region || !accessKeyId || !secretAccessKey) {
      throw new Error('Configure the S3 binding first')
    }
    const url = new URL(base)
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
      throw new Error('Expected an HTTPS bucket URL')
    }
    url.pathname = `${url.pathname.replace(/\/$/, '')}/bangent/${this.project}/${hash}`
    const aws = new AwsClient({ accessKeyId, secretAccessKey, region, service: 's3', retries: 1 })
    const response = await aws.fetch(url, { method, body: data?.slice(), redirect: 'error' })
    if (!response.ok) {
      throw new Error('S3 storage unavailable')
    }
    return response
  }

  async transfer(
    target: Exclude<Destination, { kind: 'cloud' }>,
    hash: string,
    size: number,
    op: VolumeCall['op'],
    data?: Uint8Array,
  ) {
    if (target.kind === 's3') {
      const response = await this.s3(hash, op === 'read' ? 'GET' : op === 'write' ? 'PUT' : 'DELETE', data)
      if (op === 'read') {
        if (Number(response.headers.get('content-length')) !== size) {
          throw new Error('S3 object size mismatch')
        }
        return new Uint8Array(await response.arrayBuffer())
      }
      await response.body?.cancel()
      return new Uint8Array()
    }
    const relay = this.env.RELAY.getByName('owner')
    const bytes = new Uint8Array(op === 'read' ? size : 0)
    const chunk = 1024 * 1024
    let offset = 0
    do {
      const part = await relay.volume({
        op,
        project: this.project,
        nodeId: target.nodeId,
        storage: target.storage,
        path: `bangent-blobs/${hash}`,
        offset,
        final: offset + chunk >= size,
        data: data?.slice(offset, offset + chunk),
      })
      if (op === 'delete') {
        break
      }
      if (op === 'read') {
        if (!part.length && offset < size) {
          throw new Error('Incomplete volume object')
        }
        bytes.set(part, offset)
      }
      offset += op === 'read' ? part.length : chunk
    } while (offset < size)
    return bytes
  }
}
