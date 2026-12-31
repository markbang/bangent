import { isPullRequest } from '../src/follow-ups/checks'
import { requiredChecks } from '../src/follow-ups/required-checks'
import type { RequiredResult } from '../src/follow-ups/required-checks'
import type { Env } from './contracts'

async function request(env: Env, resource: string, signal: AbortSignal, body?: string) {
  if (!env.GITHUB_TOKEN) {throw new Error('GitHub is not configured')}
  const response = await fetch(`https://api.github.com/${resource}`, {
    redirect: 'manual', signal, ...(body && { method: 'POST', body }),
    headers: {
      'User-Agent': 'bangent', Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json',
      ...(body && { 'Content-Type': 'application/json' }),
    },
  })
  if (!response.ok) {throw new Error(`GitHub HTTP ${response.status}`)}
  return response
}

export function github(env: Env, repo: string, path: string) {
  if (!/^[a-z0-9-]+\/[\w.-]+$/i.test(repo) || /^\.+$/.test(repo.split('/')[1]) ||
      path && !/^(?:issues|pulls|commits|actions\/runs)(?:\/[\w-]+)*$/.test(path)) {throw new Error('Invalid GitHub resource')}
  return request(env, `repos/${repo}${path && `/${path}`}`, AbortSignal.timeout(15_000))
}

// The shared verifier speaks gh. Translate only its two read operations, never run a shell.
export async function required(env: Env, repo: string, pr: number): Promise<RequiredResult> {
  if (!isPullRequest(repo, pr)) {return 'unavailable'}
  const [owner, name] = repo.split('/')
  const signal = AbortSignal.timeout(15_000)
  const branches = `repos/${repo}/branches/`
  let remaining = 64 * 1024
  try {
    return await requiredChecks(repo, pr, async command => {
      const query = /^gh api graphql -f query='(query\([^']+)' -f owner=/s.exec(command)?.[1]
      const branch = `gh api --method GET ${branches}`
      let response: Response
      if (query) {
        const body = JSON.stringify({ query, variables: { owner, name, number: pr } })
        response = await request(env, 'graphql', signal, body)
      } else if (command.startsWith(branch)) {
        response = await request(env, branches + command.slice(branch.length), signal)
      } else {throw new Error('Unsupported GitHub check request')}
      if (!response.body) {throw new Error('Empty GitHub response')}
      const decoder = new TextDecoder('utf-8', { fatal: true })
      let text = ''
      for await (const bytes of response.body) {
        if (!ArrayBuffer.isView(bytes)) {throw new Error('Expected GitHub response bytes')}
        remaining -= bytes.byteLength
        if (remaining < 0) {throw new Error('GitHub check response too large')}
        text += decoder.decode(bytes, { stream: true })
      }
      return text + decoder.decode()
    })
  } catch {return 'unavailable'}
}

export async function check(env: Env, repo: string, number: number) {
  if (!isPullRequest(repo, number)) {return 'unavailable'}
  const pr = await (await github(env, repo, `pulls/${number}`)).json<{ head: { sha: string }; state: string }>()
  if (pr.state === 'closed') {return 'closed'}
  if (pr.state !== 'open' || !/^[a-f0-9]{40}$/.test(pr.head.sha)) {return 'unavailable'}
  const [checks, status] = await Promise.all([
    github(env, repo, `commits/${pr.head.sha}/check-runs`).then(response => response.json<{ check_runs: Array<{ conclusion: string | null }>; total_count: number }>()),
    github(env, repo, `commits/${pr.head.sha}/status`).then(response => response.json<{ total_count: number; state: string }>()),
  ])
  if (checks.total_count !== checks.check_runs.length || !Number.isInteger(status.total_count) || status.total_count < 0) {return 'unavailable'}
  if (checks.check_runs.some(run => !run.conclusion) || status.total_count && status.state === 'pending' || !checks.total_count && !status.total_count) {return 'pending'}
  return checks.check_runs.some(run => run.conclusion !== 'success') || status.total_count && status.state !== 'success' ? 'failed' : 'success'
}
