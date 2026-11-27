import { randomUUID } from 'node:crypto'

export interface ApprovalRequest {
  runId: string
  tool: 'bash'
  argv: readonly string[]
  cwd: string
}

export type ApprovalDecision = { decision: 'allow' } | { decision: 'deny'; reason?: string } | { decision: 'pending'; approvalId: string; reason?: string }

/** Decides a bash request before anything starts; may return `pending` instead of waiting for the user. */
export type ApprovalHook = (request: ApprovalRequest) => ApprovalDecision | Promise<ApprovalDecision>

/** Programs that only read: none of them writes a file or runs another program from its arguments, except the flags refused below. */
const readOnly = new Set(['cat', 'head', 'tail', 'ls', 'pwd', 'stat', 'wc', 'grep', 'rg', 'printf', 'echo', 'true', 'false', 'test'])
const readOnlyGit = new Set(['status', 'diff', 'log', 'show'])

function deniedFlag(program: string, args: readonly string[]): string | undefined {
  if (program === 'rg') return args.find((a) => a.startsWith('--pre'))
  if (program === 'git') return args.find((a) => a.startsWith('--output') || a === '--ext-diff')
  return undefined
}

/** Allows a read-only argv run by bare program name; everything else needs the user. */
export const defaultApproval = ({ argv }: ApprovalRequest): ApprovalDecision => {
  const [program = '', ...args] = argv
  if (program.includes('/')) return { decision: 'deny', reason: `${program} is a path, not a read-only program name` }
  if (program === 'git') {
    if (!readOnlyGit.has(args[0] ?? '')) return { decision: 'deny', reason: `git ${args[0] ?? ''} is not one of git ${[...readOnlyGit].join('|')}` }
  } else if (!readOnly.has(program)) {
    return { decision: 'deny', reason: `${program} is not a read-only program` }
  }
  const flag = deniedFlag(program, args)
  if (flag !== undefined) return { decision: 'deny', reason: `${program} ${flag} can write files or run programs` }
  return { decision: 'allow' }
}

/** `defaultApproval`, except that a command it would deny waits for the user instead: the bridge holds it as a pending approval. */
export const askApproval: ApprovalHook = (request) => {
  const decision = defaultApproval(request)
  if (decision.decision === 'allow') return decision
  return { decision: 'pending', approvalId: randomUUID(), ...(decision.decision === 'deny' && decision.reason !== undefined && { reason: decision.reason }) }
}
