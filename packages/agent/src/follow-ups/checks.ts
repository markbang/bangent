import type { Sandbox } from '../pi/sandbox-tools'

type CheckStatus = 'pending' | 'passed' | 'failed' | 'unavailable'
const timeout = 15
const maxBytes = 64 * 1024

export function isPullRequest(repo: string, pr: number): boolean {
  return typeof repo === 'string' && /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}\/(?!\.{1,2}$)[a-z0-9._][a-z0-9._-]{0,99}$/i.test(repo)
    && Number.isSafeInteger(pr) && pr > 0
}

function status(output: string, exitCode: number | null): CheckStatus {
  if (exitCode !== 0 && exitCode !== 1 && exitCode !== 8) {return 'unavailable'}
  // gh reports an empty check suite on stderr rather than as JSON.
  if (exitCode === 1 && /^no checks reported on the '.+' branch$/.test(output.trim())) {return 'pending'}
  const checks: unknown = JSON.parse(output)
  if (!Array.isArray(checks)) {return 'unavailable'}
  const buckets = new Set<string>()
  for (const check of checks as Array<unknown>) {
    if (!check || typeof check !== 'object' || !('bucket' in check)) {return 'unavailable'}
    const { bucket } = check
    if (typeof bucket !== 'string' || !['pass', 'fail', 'pending', 'skipping', 'cancel'].includes(bucket)) {return 'unavailable'}
    buckets.add(bucket)
  }
  if (exitCode === 8 || buckets.has('pending')) {return 'pending'}
  if (buckets.has('fail') || buckets.has('cancel')) {return 'failed'}
  if (exitCode !== 0) {return 'unavailable'}
  return buckets.has('pass') ? 'passed' : 'pending'
}

export async function checkPullRequest(sandbox: Sandbox | undefined, cwd: string, repo: string, pr: number, signal: AbortSignal): Promise<CheckStatus> {
  if (!sandbox || signal.aborted || !isPullRequest(repo, pr)) {return 'unavailable'}
  const limit = new AbortController()
  const stop = AbortSignal.any([signal, limit.signal, AbortSignal.timeout(timeout * 1000)])
  const command = `gh pr checks ${pr} --repo ${repo} --json bucket`
  const chunks: Array<Buffer> = []
  let bytes = 0
  try {
    const { exitCode } = await sandbox.client.exec({ id: crypto.randomUUID(), command, cwd, timeout }, {
      signal: stop,
      onData(data) {
        bytes += data.length
        if (bytes > maxBytes) {limit.abort()}
        else if (data.length) {chunks.push(data)}
      },
    })
    return stop.aborted ? 'unavailable' : status(Buffer.concat(chunks).toString(), exitCode)
  } catch {
    return 'unavailable'
  }
}
