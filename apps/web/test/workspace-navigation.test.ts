import { expect, test } from 'bun:test'

// The transport binds its login once per document. Never reset it in a running workspace.
function visit(steps: string) {
  const result = Bun.spawnSync([process.execPath, '--no-install', '--no-env-file', `${import.meta.dir}/workspace-document.ts`, ...steps.split(' ')])
  if (result.exitCode !== 0) {throw new Error(result.stderr.toString())}
  return result.stdout.toString().trim()
}

for (const [stream, start, effects] of [
  ['session', 'session stopped', 'move:new running'],
  ['list', 'list', 'remove:old'],
]) {
  test(`a live ${stream} still delivers after the same login is confirmed again`, () => {
    expect(visit(`${stream} buffered`)).toBe(`${start} buffered ${effects}`)
    expect(visit(`${stream} blur focus pending release buffered`)).toBe(`${start} blur focus pending 1 checks release buffered ${effects}`)
  })

  test(`a retired workspace ignores buffered ${stream} effects before component cleanup`, () => {
    expect(visit(`${stream} buffered loss`)).toBe(`${start} buffered loss clear retire /login`)
  })
}

test('marking the new chat keeps first memory live, but another visit to the same path aborts it', () => {
  expect(visit('first')).toBe('first marked live aborted')
})

test('a tab return checks once, without reusing a check from an earlier absence or history restore', () => {
  for (const back of ['blur focus', 'hidden visible', 'blur hidden visible focus']) {
    expect(visit(`${back} pending release`)).toBe(`${back} pending 1 checks release`)
  }
  expect(visit('hidden visible hidden visible focus pending release')).toBe('hidden visible hidden canceled visible focus pending 2 checks release')
  expect(visit('pagehide pageshow focus pending release')).toBe('pagehide pageshow focus pending 1 checks release')
  expect(visit('pagehide pageshow blur focus pending release')).toBe('pagehide pageshow blur canceled focus pending 2 checks release')
})

test('login loss during reload retires the workspace without replacing the pending document', () => {
  expect(visit('reload loss focus pagehide abort')).toBe('reload loss clear retire focus pagehide abort')
})

test('a canceled or failed reload leaves the retired document responsible for login once', () => {
  for (const failure of ['abort', 'navigateerror']) {
    expect(visit(`reload loss ${failure} focus`)).toBe(`reload loss clear retire ${failure} /login focus`)
  }
})

test('a page hidden before login loss waits for restoration, not the next focus', () => {
  expect(visit('pagehide loss focus pageshow pageshow')).toBe('pagehide loss clear retire focus pageshow /login pageshow')
})

test('beforeunload alone and an already canceled reload do not suppress a live redirect', () => {
  expect(visit('unsupported beforeunload loss')).toBe('unsupported beforeunload loss clear retire /login')
  expect(visit('reload abort loss')).toBe('reload abort loss clear retire /login')
})
