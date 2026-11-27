import { afterEach, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { WorkspaceError } from '../../server/workspace'
import { cleanup, manifestEntries, open, snapshotTree, storeEntries, tempBase, write } from './helpers'

afterEach(cleanup)

const blobOf = (data: string, seq: number, path: string) => manifestEntries(data, 'ws', seq).find((e) => e.path === path)!.blob
const packs = (data: string) => storeEntries(data, 'ws').filter((e) => e.startsWith('packs/'))

async function project(files: Record<string, string>) {
  const { project, data, base } = tempBase()
  write(project, files)
  const ws = await open(data)
  const binding = await ws.bind('ws', project, 's1')
  return { project, data, base, ws, binding }
}

describe('pack layout', () => {
  test('a repeat checkpoint stores only changed bytes; identical content is stored once', async () => {
    const { data, ws, binding, project: root } = await project({ 'a.txt': 'aaaa', 'b.txt': 'bbbb', 'copy-of-a.txt': 'aaaa', 'empty.txt': '' })
    const first = await ws.checkpoint(binding, 'manual')
    expect(first.bytesCopied).toBe(8)
    expect(statSync(join(data, 'store/ws/packs/1')).size).toBe(8)
    expect(blobOf(data, 1, 'copy-of-a.txt')).toEqual(blobOf(data, 1, 'a.txt'))

    write(root, { 'b.txt': 'BBBBBB' })
    const second = await ws.checkpoint(binding, 'turn-end')
    expect(second.bytesCopied).toBe(6)
    expect(statSync(join(data, 'store/ws/packs/2')).size).toBe(6)
    expect(blobOf(data, 2, 'a.txt')).toEqual(blobOf(data, 1, 'a.txt'))
    expect(blobOf(data, 2, 'b.txt')).toEqual({ pack: 2, offset: 0 })

    const third = await ws.checkpoint(binding, 'turn-end')
    expect(third.bytesCopied).toBe(0)
    expect(packs(data)).toEqual(['packs/1', 'packs/2'])
  })

  test('a pack shared by two snapshots survives gc of the first, serves rewind and restore, and is reclaimed when nothing references it', async () => {
    const { data, ws, binding, project: root } = await project({ 'keep.txt': 'from pack 1', 'src/edit.ts': 'v1', 'src/gone.ts': 'gone later' })
    utimesSync(join(root, 'keep.txt'), 1_700_000_000, 1_700_000_000)
    chmodSync(join(root, 'keep.txt'), 0o640)
    await ws.checkpoint(binding, 'manual')
    write(root, { 'src/edit.ts': 'v2 from pack 2' })
    const shared = await ws.checkpoint(binding, 'manual')
    const sharedTree = snapshotTree(root)
    expect(blobOf(data, 2, 'keep.txt')!.pack).toBe(1)
    expect(blobOf(data, 2, 'src/edit.ts')!.pack).toBe(2)

    await ws.gc({ keepPerWorkspace: 1 })
    expect(storeEntries(data, 'ws')).toEqual(['2', 'packs/1', 'packs/2'])
    expect(await ws.verify('ws', 2)).toEqual({ seq: 2, ok: true, mismatched: [], missing: [] })

    write(root, { 'keep.txt': 'changed', 'src/edit.ts': 'v3', 'new.ts': 'new' })
    Bun.spawnSync(['rm', join(root, 'src/gone.ts')])
    await ws.rewind(binding, shared.seq)
    expect(snapshotTree(root)).toEqual(sharedTree)
    expect(statSync(join(root, 'keep.txt')).mode & 0o777).toBe(0o640)
    expect(Math.round(statSync(join(root, 'keep.txt')).mtimeMs / 1000)).toBe(1_700_000_000)

    write(root, { 'keep.txt': 'changed again' })
    await ws.restore(binding, shared.seq, ['keep.txt'])
    expect(readFileSync(join(root, 'keep.txt'), 'utf8')).toBe('from pack 1')

    write(root, { 'keep.txt': 'new bytes', 'src/edit.ts': 'v4', 'src/gone.ts': 'new too' })
    const latest = await ws.checkpoint(binding, 'manual')
    expect(manifestEntries(data, 'ws', latest.seq).flatMap((e) => (e.blob && e.size > 0 ? [e.blob.pack] : []))).not.toContain(1)
    const report = await ws.gc({ keepPerWorkspace: 1 })
    expect(packs(data)).toEqual([`packs/${latest.seq}`])
    expect(report.orphansRemoved).toBeGreaterThanOrEqual(2)
    expect((await ws.verify('ws', latest.seq)).ok).toBe(true)
  })

  test('a corrupted shared pack is reported by every snapshot that reads it', async () => {
    const { data, ws, binding, project: root } = await project({ 'shared.txt': 'shared bytes', 'x.txt': 'x1' })
    await ws.checkpoint(binding, 'manual')
    write(root, { 'x.txt': 'x2' })
    await ws.checkpoint(binding, 'manual')
    const file = join(data, 'store/ws/packs/1')
    chmodSync(file, 0o644)
    const bytes = readFileSync(file)
    bytes[blobOf(data, 1, 'shared.txt')!.offset] ^= 0xff
    writeFileSync(file, bytes)
    expect(await ws.verify('ws', 1)).toMatchObject({ ok: false, mismatched: ['shared.txt'] })
    expect(await ws.verify('ws', 2)).toMatchObject({ ok: false, mismatched: ['shared.txt'] })
    const error = await ws.rewind(binding, 2).catch((e: unknown) => e)
    expect((error as WorkspaceError).code).toBe('checkpoint_corrupt')
  })

  test('gc keeps the packs of a snapshot in use and reclaims them once it is released', async () => {
    let release: (() => void) | undefined
    let reached: (() => void) | undefined
    const held = new Promise<void>((resolve) => (reached = resolve))
    const { project: root, data } = tempBase()
    write(root, { 'a.txt': 'only in pack 1' })
    const ws = await open(data, {
      async onPoint(point) {
        if (point === 'verify:pinned' && !release) {
          reached!()
          await new Promise<void>((resolve) => (release = resolve))
        }
      },
    })
    const binding = await ws.bind('ws', root, 's1')
    await ws.checkpoint(binding, 'manual')
    write(root, { 'a.txt': 'in pack 2' })
    await ws.checkpoint(binding, 'manual')
    const verifying = ws.verify('ws', 1)
    await held
    await ws.gc({ keepPerWorkspace: 1 })
    expect(storeEntries(data, 'ws')).toEqual(['1', '2', 'packs/1', 'packs/2'])
    release!()
    expect((await verifying).ok).toBe(true)
    await ws.gc({ keepPerWorkspace: 1 })
    expect(storeEntries(data, 'ws')).toEqual(['2', 'packs/2'])
  })

  test('gc deletes no pack while a committed manifest cannot be read', async () => {
    const { data, ws, binding, project: root } = await project({ 'a.txt': 'a1' })
    await ws.checkpoint(binding, 'manual')
    write(root, { 'a.txt': 'a2' })
    await ws.checkpoint(binding, 'manual')
    Bun.spawnSync(['rm', '-f', join(data, 'store/ws/2/manifest.json')])
    write(root, { 'a.txt': 'a3' })
    await ws.checkpoint(binding, 'manual')
    writeFileSync(join(data, 'store/ws/packs/99'), 'stray')
    await ws.gc({ keepPerWorkspace: 3 })
    expect(packs(data)).toEqual(['packs/1', 'packs/2', 'packs/3', 'packs/99'])
  })

  test('startup removes packs that no snapshot references and keeps the rest', async () => {
    const { data, ws, binding, project: root } = await project({ 'a.txt': 'a', 'b.txt': 'b' })
    await ws.checkpoint(binding, 'manual')
    write(root, { 'b.txt': 'b2' })
    await ws.checkpoint(binding, 'manual')
    ws.close()
    writeFileSync(join(data, 'store/ws/packs/7'), 'abandoned')
    writeFileSync(join(data, 'store/ws/packs/3.partial'), 'abandoned')
    const again = await open(data)
    expect(packs(data)).toEqual(['packs/1', 'packs/2'])
    expect(again.startup.removedOrphans.map((p) => p.split('/').slice(-2).join('/')).sort()).toEqual(['packs/3.partial', 'packs/7'])
    expect((await again.verify('ws', 1)).ok).toBe(true)
    expect((await again.verify('ws', 2)).ok).toBe(true)
  })

  test('empty files and directories round-trip without pack bytes', async () => {
    const { data, ws, binding, project: root } = await project({ 'empty.txt': '', 'dir/also-empty': '' })
    const target = await ws.checkpoint(binding, 'manual')
    expect(target.bytesCopied).toBe(0)
    expect(existsSync(join(data, 'store/ws/packs/1'))).toBe(false)
    expect((await ws.verify('ws', 1)).ok).toBe(true)
    write(root, { 'empty.txt': 'not empty now' })
    await ws.rewind(binding, target.seq)
    expect(snapshotTree(root)).toEqual({ 'dir/': '', 'dir/also-empty': '', 'empty.txt': '' })
  })

  test('a version 1 snapshot, with every file under tree/ and no pack, still verifies, rewinds and is collected', async () => {
    const { data, ws, binding, project: root } = await project({ 'a.txt': 'v1 a', 'src/b.ts': 'v1 b' })
    symlinkSync('a.txt', join(root, 'link'))
    await ws.checkpoint(binding, 'manual')
    const dir = join(data, 'store/ws/1')
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { version: number; entries: { path: string; type: string; target?: string; blob?: unknown }[] }
    for (const entry of manifest.entries) {
      const target = join(dir, 'tree', entry.path)
      mkdirSync(join(target, '..'), { recursive: true })
      if (entry.type === 'dir') mkdirSync(target, { recursive: true })
      else if (entry.type === 'symlink') symlinkSync(entry.target!, target)
      else writeFileSync(target, readFileSync(join(root, entry.path)), { mode: 0o444 })
      delete entry.blob
    }
    manifest.version = 1
    rmSync(join(dir, 'manifest.json'), { force: true })
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
    rmSync(join(data, 'store/ws/packs/1'))
    const v1Tree = snapshotTree(root)

    expect(await ws.verify('ws', 1)).toEqual({ seq: 1, ok: true, mismatched: [], missing: [] })
    write(root, { 'a.txt': 'v2 a', 'src/c.ts': 'new' })
    await ws.rewind(binding, 1)
    expect(snapshotTree(root)).toEqual(v1Tree)

    write(root, { 'src/b.ts': 'v3 b' })
    const next = await ws.checkpoint(binding, 'manual')
    await ws.gc({ keepPerWorkspace: 1 })
    expect(storeEntries(data, 'ws')).toEqual([String(next.seq), `packs/${next.seq}`])
    expect((await ws.verify('ws', next.seq)).ok).toBe(true)
  })
})
