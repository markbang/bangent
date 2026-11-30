import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const publicDir = join(import.meta.dir, '..', 'public')

type ManifestIcon = { src: string; sizes: string; type: string; purpose: string }
type Manifest = { name: string; short_name: string; start_url: string; scope: string; display: string; icons: ManifestIcon[] }

const manifest: Manifest = await Bun.file(join(publicDir, 'manifest.webmanifest')).json()

/** Width and height from a PNG's IHDR chunk, so a wrong-size icon fails the installability check. */
function pngSize(path: string): { width: number; height: number } {
  const bytes = readFileSync(path)
  expect(bytes.toString('latin1', 1, 4)).toBe('PNG')
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

describe('PWA assets', () => {
  test('the manifest makes the app installable', () => {
    expect(manifest.name).toBe('bangent')
    expect(manifest.short_name).toBe('bangent')
    expect(manifest.start_url).toBe('/')
    expect(manifest.scope).toBe('/')
    expect(manifest.display).toBe('standalone')

    const sizes = manifest.icons.map((icon) => icon.sizes)
    expect(sizes).toContain('192x192')
    expect(sizes).toContain('512x512')
    expect(manifest.icons.some((icon) => icon.purpose === 'maskable' && icon.sizes === '512x512')).toBe(true)
  })

  test('every icon exists at its declared size, plus the Apple touch icon', () => {
    for (const icon of manifest.icons) {
      const path = join(publicDir, icon.src)
      expect(existsSync(path), `${icon.src} is missing`).toBe(true)
      const [width, height] = icon.sizes.split('x').map(Number)
      expect(pngSize(path), icon.src).toEqual({ width, height })
    }
    expect(pngSize(join(publicDir, 'apple-touch-icon.png'))).toEqual({ width: 180, height: 180 })
  })

  test('the service worker is served so installs keep working', () => {
    expect(existsSync(join(publicDir, 'sw.js'))).toBe(true)
  })
})
