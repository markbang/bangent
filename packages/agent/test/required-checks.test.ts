import type { JsonObject } from '@bangent/protocol'
import { SandboxClient } from '@bangent/sandbox'
import { expect, test } from 'bun:test'
import { checkRequired } from '../src/follow-ups/checks'

const head = 'a'.repeat(40)
const passed = { head, state: 'passed' } as const
const run = (name: string, conclusion = 'SUCCESS', databaseId = 77) => ({ __typename: 'CheckRun', name, isRequired: true, status: 'COMPLETED', conclusion, checkSuite: { app: { databaseId } } })
const legacy = { __typename: 'StatusContext', context: 'unit', state: 'SUCCESS', isRequired: true }
const page = (nodes: Array<JsonObject>) => ({ totalCount: nodes.length, pageInfo: { hasNextPage: false }, nodes })
const rule = { type: 'REQUIRED_STATUS_CHECKS', parameters: { requiredStatusChecks: [{ context: 'build', integrationId: 77 }] } }
const classic = { requiresStatusChecks: true, requiredStatusChecks: [{ context: 'unit', app: null }] }
const base = { refUpdateRule: { requiredStatusCheckContexts: ['unit'] }, branchProtectionRule: classic, rules: page([rule]) }
const rulesOnly = { refUpdateRule: { requiredStatusCheckContexts: [] }, branchProtectionRule: null, rules: page([rule]) }
const readOnly = { ...base, branchProtectionRule: null }
const protection = (app_id: number | null) => ({ name: 'release/latest', protection: { required_status_checks: { enforcement_level: 'non_admins', contexts: ['unit'], checks: [{ context: 'unit', app_id }] } } })
function sample(nodes: Array<JsonObject> = [legacy, run('build')], ref: JsonObject = base) {
  return { state: 'OPEN', headRefOid: head, baseRefName: 'release/latest', baseRef: ref,
    commits: { nodes: [{ commit: { oid: head, statusCheckRollup: { contexts: page(nodes) } } }] } }
}
async function check(pullRequest: JsonObject, summary?: JsonObject, extra: JsonObject = {}) {
  const client = new SandboxClient({ url: 'http://sandbox.invalid', token: '' })
  const commands: Array<string> = []
  client.exec = async (job, { onData }) => {
    commands.push(job.command)
    if (commands.length > 1 && !summary) {return { exitCode: 1 }}
    onData(Buffer.from(JSON.stringify(commands.length === 1 ? { data: { repository: { pullRequest } }, ...extra } : summary)))
    return { exitCode: 0 }
  }
  const result = await checkRequired({ client }, '/work', 'demo/project', 42, new AbortController().signal)
  expect(commands[0]).toStartWith("gh api graphql -f query='query(")
  expect(commands[0]).not.toContain('mutation')
  expect(commands[0]).toContain('detailsUrl url')
  expect(commands[0]).toContain('targetUrl')
  expect(commands[0]).toEndWith("' -f owner=demo -f name=project -F number=42")
  if (summary) {expect(commands.slice(1)).toEqual(['gh api --method GET repos/demo/project/branches/release%2Flatest'])}
  else {expect(commands).toHaveLength(1)}
  return result
}

test('requires the union of classic and active rules, including app pins even without admin visibility', async () => {
  expect(await check(sample())).toEqual(passed)
  expect(await check(sample([legacy]))).toBe('pending')
  expect(await check(sample([run('build')]))).toBe('pending')
  expect(await check(sample([legacy, run('build'), { ...run('optional', 'FAILURE'), isRequired: false }]))).toEqual(passed)
  expect(await check(sample([run('build')], rulesOnly))).toEqual(passed)
  expect(await check(sample([{ ...run('build', 'SUCCESS', 78), isRequired: false }], rulesOnly))).toBe('pending')
  expect(await check(sample([run('build', 'SUCCESS', 78)], rulesOnly))).toBe('unavailable')
  expect(await check(sample([legacy, run('build')], readOnly), protection(null))).toEqual(passed)
  expect(await check(sample([legacy, run('build')], readOnly), protection(77))).toBe('unavailable')
  expect(await check(sample([run('unit'), run('build')], readOnly), protection(77))).toEqual(passed)
  expect(await check(sample([run('unit'), run('build')], readOnly), {})).toBe('unavailable')
  expect(await check({ ...sample([], readOnly), baseRefName: 'x;echo bad' })).toBe('unavailable')
})

test.each(['trunk', 'Release/latest', 'release%2Flatest', '', 7, null, undefined])('rejects a protection summary with the wrong branch identity: %j', async name => {
  const summary = protection(null)
  const response = name === undefined ? { protection: summary.protection } : { ...summary, name }
  expect(await check(sample([legacy, run('build')], readOnly), response)).toBe('unavailable')
})

test('waits for a unique run from the same app without guessing from order or outcome', async () => {
  const success = run('build')
  const failure = run('build', 'FAILURE')
  const running = { ...success, status: 'IN_PROGRESS', conclusion: null }
  for (const attempts of [[failure, running], [running, failure], [success, failure], [success, success], [failure, failure]]) {
    expect(await check(sample([legacy, ...attempts]))).toBe('pending')
  }
  expect(await check(sample([{ ...legacy, state: 'FAILURE' }, success, success]))).toEqual({ head, state: 'failed', failures: [{ name: 'unit' }] })
  expect(await check(sample([legacy, success, run('build', 'SUCCESS', 78)]))).toBe('unavailable')
  expect(await check(sample([run('unit'), run('unit', 'SUCCESS', 78), success]))).toBe('unavailable')
  expect(await check(sample([legacy, legacy, success]))).toBe('unavailable')
})

test('only current unambiguous explicit success counts', async () => {
  for (const conclusion of ['CANCELLED', 'FAILURE', 'SKIPPED', 'NEUTRAL', 'TIMED_OUT']) {
    expect(await check(sample([legacy, run('build', conclusion)]))).toEqual({ head, state: 'failed', failures: [{ name: 'build' }] })
  }
  expect(await check(sample([legacy, { ...run('build'), status: 'IN_PROGRESS', conclusion: null }]))).toBe('pending')
  expect(await check(sample([{ ...legacy, state: 'EXPECTED' }, run('build')]))).toBe('pending')
  expect(await check(sample([legacy, run('build', 'UNRECOGNIZED')]))).toBe('unavailable')
  expect(await check(sample([legacy, run('build'), run('unexpected')]))).toBe('unavailable')
  expect(await check({ ...sample(), headRefOid: 'b'.repeat(40) })).toBe('pending')
  expect(await check({ ...sample(), state: 'MERGED' })).toEqual({ head, state: 'merged' })
  expect(await check({ ...sample(), state: 'CLOSED' })).toEqual({ head, state: 'closed' })
  expect(await check(sample([{ ...legacy, isRequired: false }], { ...rulesOnly, rules: page([]) }))).toEqual({ head, state: 'none' })
})

test('reports each failed required result once, never a pending, ambiguous or optional detail', async () => {
  const url = 'https://github.com/demo/project/actions/runs/32/job/9'
  const targetUrl = 'https://ci.example.test/summary/42'
  const build = { ...run('build', 'FAILURE'), detailsUrl: 'javascript:ignored', url }
  const unit = { ...legacy, state: 'ERROR', targetUrl }
  const optional = { ...run('optional', 'FAILURE'), isRequired: false, detailsUrl: 'https://ci.example.test/other' }
  expect(await check(sample([optional, build, unit], { ...base, rules: page([rule, rule]) }))).toEqual({
    head, state: 'failed', failures: [{ name: 'unit', link: targetUrl }, { name: 'build', link: url }],
  })
  expect(await check(sample([unit, build, build]))).toEqual({ head, state: 'failed', failures: [{ name: 'unit', link: targetUrl }] })
  expect(await check(sample([{ ...legacy, state: 'PENDING' }, { ...build, detailsUrl: targetUrl }]))).toEqual({
    head, state: 'failed', failures: [{ name: 'build', link: targetUrl }],
  })
  expect(await check(sample([unit, build, { ...run('build', 'FAILURE', 78), isRequired: false }]))).toEqual({
    head, state: 'failed', failures: [{ name: 'unit', link: targetUrl }, { name: 'build', link: url }],
  })
})

test('unusable metadata cannot hide a failure or turn its name into a link line', async () => {
  const context = 'build\nhttps://forged.test/page\u202e'
  const ref = { ...rulesOnly, rules: page([{ ...rule, parameters: { requiredStatusChecks: [{ context, integrationId: 77 }] } }]) }
  for (const detailsUrl of [null, 3, '', 'javascript:void(0)', 'http://ci.example.test/job', 'https://user:password@ci.example.test/job',
    'https://ci.example.test/job?token=secret', 'https://ci.example.test/path#secret', 'https://ci.example.test/ghp_token',
    'https://ci.example.test/job\nhttps://forged.test', 'https://ci.example.test/%0a', 'https://localhost/path', 'https://127.0.0.1/job']) {
    expect(await check(sample([{ ...run(context, 'FAILURE'), detailsUrl }], ref))).toEqual({
      head, state: 'failed', failures: [{ name: 'build [redacted]' }],
    })
  }
})

test('partial reads, malformed rules, permission errors and oversized responses never turn green', async () => {
  const truncated = sample()
  truncated.commits.nodes[0].commit.statusCheckRollup.contexts.pageInfo.hasNextPage = true
  expect(await check(truncated)).toBe('unavailable')
  expect(await check(sample([legacy], { ...base, rules: { ...page([]), totalCount: 1 } }))).toBe('unavailable')
  for (const type of ['REQUIRED_STATUS_CHECKS', 'WORKFLOWS', 'UNKNOWN']) {
    expect(await check(sample([legacy], { ...base, rules: page([{ type, parameters: null }]) }))).toBe('unavailable')
  }
  expect(await check(sample(), undefined, { errors: [{ message: 'denied' }] })).toBe('unavailable')
  expect(await check(sample(), undefined, { padding: 'x'.repeat(65_536) })).toBe('unavailable')
  expect(await check({ ...sample(), baseRef: null })).toBe('unavailable')
})
