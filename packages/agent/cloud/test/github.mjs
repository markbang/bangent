import { Response } from 'miniflare'

const head = 'a'.repeat(40)
const page = nodes => ({ totalCount: nodes.length, nodes, pageInfo: { hasNextPage: false } })
const run = (name, conclusion, isRequired = true) => ({
  __typename: 'CheckRun', name, isRequired, status: 'COMPLETED', conclusion, checkSuite: { app: { databaseId: 77 } },
})

export async function githubFixture(request) {
  const url = new URL(request.url)
  if (url.origin !== 'https://api.github.com' || request.headers.get('authorization') !== 'Bearer fixture') {return new Response(null, { status: 403 })}
  if (url.pathname === '/graphql' && request.method === 'POST') {
    const { query, variables } = await request.json()
    const { owner, name, number } = variables
    if (!query.startsWith('query(') || !query.includes('isRequired(') || owner !== 'demo' || name !== 'project' || number === 403) {
      return new Response(null, { status: 403 })
    }
    const passing = number === 1
    const checks = number === 5 ? [run('optional', 'SUCCESS', false)] : [
      run('lint', passing ? 'SUCCESS' : 'SKIPPED'), run('test', passing ? 'SUCCESS' : 'NEUTRAL'), run('optional', 'FAILURE', false),
    ]
    const baseRef = {
      branchProtectionRule: null, refUpdateRule: number === 5 ? null : { requiredStatusCheckContexts: ['lint', 'test'] }, rules: page([]),
    }
    const pullRequest = {
      state: 'OPEN', headRefOid: head, baseRefName: 'release/latest', baseRef,
      commits: { nodes: [{ commit: { oid: head, statusCheckRollup: { contexts: page(checks) } } }] },
    }
    return Response.json({ data: { repository: { pullRequest } }, ...(number === 3 && { errors: [{ message: 'Incomplete' }] }) })
  }
  if (request.method === 'GET') {
    const path = url.pathname
    if (path === '/repos/demo/project/branches/release%2Flatest') {
      const contexts = ['lint', 'test']
      const checks = contexts.map(context => ({ context, app_id: 77 }))
      return Response.json({ name: 'release/latest', protection: { required_status_checks: { enforcement_level: 'everyone', contexts, checks } } })
    }
    if (path === '/repos/demo/project/pulls/4') {return Response.json({ state: 'open', head: { sha: head } })}
    if (path === `/repos/demo/project/commits/${head}/check-runs`) {
      return Response.json({ total_count: 2, check_runs: [{ conclusion: 'neutral' }, { conclusion: 'skipped' }] })
    }
    if (path === `/repos/demo/project/commits/${head}/status`) {return Response.json({ total_count: 0, state: 'pending' })}
  }
  return new Response(null, { status: 404 })
}
