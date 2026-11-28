import { afterEach, describe, expect, test } from 'bun:test'
import { lstatSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { isOpaqueDir, makeWhiteout, setOpaqueDir } from '../../server/workspace/native'
import { cleanup, open, tempBase, write } from './helpers'

afterEach(cleanup)

const isWhiteout = (path: string) => {
  const stat = lstatSync(path, { bigint: true })
  return stat.isCharacterDevice() && stat.rdev === 0n
}

describe.if(process.platform === 'linux')('overlay marks', () => {
  test('a checkpoint keeps whiteouts and opaque directories, and a rewind and a restore bring them back', async () => {
    const { project, data } = tempBase()
    write(project, { 'kept.txt': 'k', 'dir/a.txt': 'a' })
    makeWhiteout(join(project, 'gone'))
    setOpaqueDir(join(project, 'dir'))
    const ws = await open(data)
    const binding = await ws.bind('ws', project, 's1')
    const first = await ws.checkpoint(binding, 'manual')
    expect(first.skipped).toEqual([])

    rmSync(join(project, 'gone'))
    rmSync(join(project, 'dir'), { recursive: true })
    write(project, { 'dir/b.txt': 'b' })
    const second = await ws.checkpoint(binding, 'manual')

    await ws.rewind(binding, first.seq)
    expect(isWhiteout(join(project, 'gone'))).toBe(true)
    expect(isOpaqueDir(join(project, 'dir'))).toBe(true)
    expect(readdirSync(join(project, 'dir'))).toEqual(['a.txt'])
    expect(readFileSync(join(project, 'kept.txt'), 'utf8')).toBe('k')

    await ws.rewind(binding, second.seq)
    expect(readdirSync(project).sort()).toEqual(['dir', 'kept.txt'])
    expect(isOpaqueDir(join(project, 'dir'))).toBe(false)

    await ws.restore(binding, first.seq, ['gone'])
    expect(isWhiteout(join(project, 'gone'))).toBe(true)
  })
})
