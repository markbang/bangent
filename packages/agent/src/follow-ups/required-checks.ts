import { Type } from 'typebox'
import type { Static, TSchema } from 'typebox'
import { Value } from 'typebox/value'

type FailedCheck = { name: string; link?: string }
export type RequiredResult = 'unavailable' | 'pending' | { head: string; state: 'passed' | 'closed' | 'merged' | 'none' }
  | { head: string; state: 'failed'; failures: Array<FailedCheck> }

const query = `query($owner:String!, $name:String!, $number:Int!) {
  repository(owner:$owner, name:$name) {
    pullRequest(number:$number) {
      state headRefOid baseRefName
      baseRef {
        refUpdateRule { requiredStatusCheckContexts }
        branchProtectionRule { requiresStatusChecks requiredStatusChecks { context app { databaseId } } }
        rules(first:100) { totalCount pageInfo { hasNextPage } nodes {
          type parameters { ... on RequiredStatusChecksParameters { requiredStatusChecks { context integrationId } } }
        } }
      }
      commits(last:1) { nodes { commit { oid statusCheckRollup { contexts(first:100) {
        totalCount pageInfo { hasNextPage } nodes {
          __typename
          ... on CheckRun { name status conclusion detailsUrl url isRequired(pullRequestNumber:$number) checkSuite { app { databaseId } } }
          ... on StatusContext { context state targetUrl isRequired(pullRequestNumber:$number) }
        }
      } } } } }
    }
  }
}`

const nullable = <T extends TSchema>(schema: T) => Type.Union([schema, Type.Null()])
const name = Type.String({ minLength: 1 })
const oid = Type.String({ pattern: '^[a-f0-9]{40}$' })
const appId = Type.Integer({ minimum: 1 })
const app = nullable(Type.Object({ databaseId: appId }))
const page = { totalCount: Type.Integer({ minimum: 0, maximum: 100 }), pageInfo: Type.Object({ hasNextPage: Type.Literal(false) }) }
const contexts = Type.Object({ ...page, nodes: Type.Array(Type.Union([
  Type.Object({ __typename: Type.Literal('CheckRun'), name, isRequired: Type.Boolean(), checkSuite: nullable(Type.Object({ app })),
    detailsUrl: Type.Optional(Type.Unknown()), url: Type.Optional(Type.Unknown()),
    status: Type.Enum(['REQUESTED', 'QUEUED', 'IN_PROGRESS', 'COMPLETED', 'WAITING', 'PENDING'] as const), conclusion: nullable(name) }),
  Type.Object({ __typename: Type.Literal('StatusContext'), context: name, targetUrl: Type.Optional(Type.Unknown()), isRequired: Type.Boolean(), state: Type.Enum(['EXPECTED', 'PENDING', 'ERROR', 'FAILURE', 'SUCCESS'] as const) }),
])) })
const base = Type.Object({
  refUpdateRule: nullable(Type.Object({ requiredStatusCheckContexts: Type.Array(name) })),
  branchProtectionRule: nullable(Type.Object({ requiresStatusChecks: Type.Boolean(), requiredStatusChecks: nullable(Type.Array(Type.Object({ context: name, app }))) })),
  rules: Type.Object({ ...page, nodes: Type.Array(Type.Object({ type: name, parameters: nullable(Type.Object({
    requiredStatusChecks: Type.Optional(Type.Array(Type.Object({ context: name, integrationId: nullable(appId) }))),
  })) })) }),
})
const snapshot = Type.Object({ data: Type.Object({ repository: Type.Object({ pullRequest: Type.Object({
  state: Type.Enum(['OPEN', 'CLOSED', 'MERGED'] as const), headRefOid: oid, baseRefName: name, baseRef: nullable(base),
  commits: Type.Object({ nodes: Type.Array(Type.Object({ commit: Type.Object({ oid, statusCheckRollup: nullable(Type.Object({ contexts })) }) })) }),
}) }) }) })
const summary = Type.Object({ name, protection: Type.Object({ required_status_checks: Type.Object({
  enforcement_level: Type.Enum(['non_admins', 'everyone'] as const), contexts: Type.Array(name),
  checks: Type.Array(Type.Object({ context: name, app_id: nullable(appId) })),
}) }) })

// Unknown rules, including required workflows, cannot be inferred from reported checks.
const unrelated = new Set(['CREATION', 'UPDATE', 'DELETION', 'REQUIRED_LINEAR_HISTORY', 'MERGE_QUEUE', 'REQUIRED_DEPLOYMENTS',
  'REQUIRED_SIGNATURES', 'PULL_REQUEST', 'REQUIRED_REVIEW_THREAD_RESOLUTION', 'NON_FAST_FORWARD', 'AUTHORIZATION', 'TAG',
  'MERGE_QUEUE_LOCKED_REF', 'LOCK_BRANCH', 'MAX_REF_UPDATES', 'COMMIT_MESSAGE_PATTERN', 'COMMIT_AUTHOR_EMAIL_PATTERN',
  'COMMITTER_EMAIL_PATTERN', 'BRANCH_NAME_PATTERN', 'TAG_NAME_PATTERN', 'WORKFLOW_UPDATES', 'CODE_SCANNING', 'CODE_QUALITY',
  'CODE_COVERAGE', 'COPILOT_CODE_REVIEW', 'LICENSE_COMPLIANCE_SCANNING', 'FILE_PATH_RESTRICTION', 'MAX_FILE_PATH_LENGTH',
  'FILE_EXTENSION_RESTRICTION', 'MAX_FILE_SIZE', 'SECRET_SCANNING'])

type Read = (command: string) => Promise<string>
type Requirement = { context: string; source: number | null }
function sameNames(names: Array<string>, checks: Array<Requirement>) {
  return names.length === checks.length && new Set(names).size === names.length && names.every(n => checks.some(c => c.context === n))
}

async function requirements(ref: Static<typeof base>, repo: string, branch: string, read: Read) {
  const { branchProtectionRule: classic, refUpdateRule, rules } = ref
  if (rules.totalCount !== rules.nodes.length) {return}
  const names = refUpdateRule?.requiredStatusCheckContexts ?? []
  let checks: Array<Requirement> = []
  if (classic?.requiresStatusChecks) {
    if (!classic.requiredStatusChecks?.length) {return}
    checks = classic.requiredStatusChecks.map(c => ({ context: c.context, source: c.app?.databaseId ?? null }))
    if (refUpdateRule && !sameNames(names, checks)) {return}
  } else if (names.length) {
    // Non-admins can see the names but need the read-only branch summary for app pins.
    if (classic || !/^[\w.-][\w./-]{0,199}$/.test(branch) || branch.includes('..') || branch === '.') {return}
    const response: unknown = JSON.parse(await read(`gh api --method GET repos/${repo}/branches/${encodeURIComponent(branch)}`))
    if (!Value.Check(summary, response) || response.name !== branch) {return}
    const { checks: reported, contexts: declared } = response.protection.required_status_checks
    checks = reported.map(c => ({ context: c.context, source: c.app_id }))
    if (!sameNames(names, checks) || !sameNames(declared, checks)) {return}
  }
  for (const rule of rules.nodes) {
    if (unrelated.has(rule.type)) {continue}
    const required = rule.parameters?.requiredStatusChecks
    if (rule.type !== 'REQUIRED_STATUS_CHECKS' || !required?.length) {return}
    checks.push(...required.map(c => ({ context: c.context, source: c.integrationId })))
  }
  return checks
}

// Detail URLs are supplied by third parties. Never follow them, or forward credentials or signed queries.
function detail(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048 || !/^https:\/\/[a-z\d.-]+\/[\w./~:@+-]+(?:\?check_suite_focus=true)?$/.test(value)) {return}
  const url = URL.parse(value)
  if (!url || url.href !== value || !/^(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z]{2,}$/.test(url.hostname) ||
      /\.(?:local|localhost|internal|lan|home|arpa)$/.test(url.hostname) || /(?:gh[pousr]_|github_pat_)/i.test(value)) {return}
  return value
}

function failure(node: Static<typeof contexts>['nodes'][number]): FailedCheck {
  const link = node.__typename === 'CheckRun' ? detail(node.detailsUrl) ?? detail(node.url) : detail(node.targetUrl)
  const raw = node.__typename === 'CheckRun' ? node.name : node.context
  const label = raw.replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .replaceAll(/(?:[a-z][\w+.-]{0,15}:\/\/|gh[pousr]_|github_pat_|(?:token|password|secret|api[_-]?key)\s*[:=]\s*|bearer\s+)\S+/gi, '[redacted]').trim()
  return { name: label || '—', ...(link && { link }) }
}

const notSuccessful = new Set(['ACTION_REQUIRED', 'TIMED_OUT', 'CANCELLED', 'FAILURE', 'NEUTRAL', 'SKIPPED', 'STARTUP_FAILURE', 'STALE'])
function verdict(head: string, required: Array<Requirement>, rollup: Static<typeof contexts> | undefined): RequiredResult {
  const nodes = rollup?.nodes ?? []
  if (rollup && rollup.totalCount !== nodes.length) {return 'unavailable'}
  const reports = nodes.map(node => ({ node, context: node.__typename === 'CheckRun' ? node.name : node.context,
    source: node.__typename === 'CheckRun' ? node.checkSuite?.app?.databaseId : undefined }))
  if (reports.some(r => r.node.isRequired && !required.some(c => c.context === r.context && (c.source === null || c.source === r.source)))) {return 'unavailable'}
  if (!required.length) {return { head, state: 'none' }}
  let pending = false
  const failed = new Set<(typeof nodes)[number]>()
  for (const check of required) {
    const matches = reports.filter(r => r.context === check.context && (check.source === null || r.source === check.source))
    if (!matches.length) {pending = true; continue}
    const { node, source } = matches[0]
    if (matches.some(r => !r.node.isRequired || r.source !== source)) {return 'unavailable'}
    if (matches.length > 1) {
      if (source === undefined) {return 'unavailable'}
      pending = true
      continue
    }
    if (node.__typename === 'StatusContext') {
      if (node.state === 'EXPECTED' || node.state === 'PENDING') {pending = true}
      else if (node.state !== 'SUCCESS') {failed.add(node)}
    } else if (node.status !== 'COMPLETED') {pending = true}
    else if (node.conclusion !== 'SUCCESS') {
      if (!node.conclusion || !notSuccessful.has(node.conclusion)) {return 'unavailable'}
      failed.add(node)
    }
  }
  if (failed.size) {return { head, state: 'failed', failures: Array.from(failed, failure) }}
  return pending ? 'pending' : { head, state: 'passed' }
}

export async function requiredChecks(repo: string, pr: number, read: Read): Promise<RequiredResult> {
  const [owner, name] = repo.split('/')
  const response: unknown = JSON.parse(await read(`gh api graphql -f query='${query}' -f owner=${owner} -f name=${name} -F number=${pr}`))
  if (!Value.Check(snapshot, response) || 'errors' in response) {return 'unavailable'}
  const { state, headRefOid: head, baseRef, baseRefName, commits } = response.data.repository.pullRequest
  if (state !== 'OPEN') {return { head, state: state === 'CLOSED' ? 'closed' : 'merged' }}
  if (!baseRef || commits.nodes.length !== 1) {return 'unavailable'}
  const { commit } = commits.nodes[0]
  if (commit.oid !== head) {return 'pending'}
  const checks = await requirements(baseRef, repo, baseRefName, read)
  return checks ? verdict(head, checks, commit.statusCheckRollup?.contexts) : 'unavailable'
}
