import { describe, expect, test } from 'bun:test'
import {
  activeApproval,
  approvalForComposer,
  approvalPartIds,
  approvalPosition,
  approvalsFromMessages,
  createApproval,
  enqueueApproval,
  isNonReadonlyCommand,
  resolveApproval,
  type ApprovalQueue,
} from '../src/chat/approvals'

const run = (id: string, command: string) => createApproval({ kind: 'run-command', sessionId: 's1', command }, id)

function queueOf(...ids: string[]): ApprovalQueue {
  return ids.reduce<ApprovalQueue>((queue, id) => enqueueApproval(queue, run(id, `rm ${id}`)), [])
}

describe('approval queue', () => {
  test('enqueue preserves order and only the first pending is active', () => {
    const queue = queueOf('a', 'b', 'c')
    expect(queue.map((request) => request.id)).toEqual(['a', 'b', 'c'])
    expect(queue.every((request) => request.status === 'pending')).toBe(true)
    expect(activeApproval(queue)?.id).toBe('a')
    expect(approvalPosition(queue)).toEqual({ current: 1, total: 3 })
  })

  test('approving the first moves the queue on to 2/3', () => {
    const queue = resolveApproval(queueOf('a', 'b', 'c'), 'a', 'approved')
    expect(queue[0]?.status).toBe('approved')
    expect(activeApproval(queue)?.id).toBe('b')
    expect(approvalPosition(queue)).toEqual({ current: 2, total: 3 })
  })

  test('cancelling records cancelled and moves on', () => {
    const queue = resolveApproval(queueOf('a', 'b'), 'a', 'cancelled')
    expect(queue[0]?.status).toBe('cancelled')
    expect(activeApproval(queue)?.id).toBe('b')
  })

  test('resolving an unknown or already-resolved id is a no-op and never mutates', () => {
    const original = queueOf('a', 'b')
    expect(resolveApproval(original, 'missing', 'approved')).toBe(original)
    const once = resolveApproval(original, 'a', 'cancelled')
    expect(resolveApproval(once, 'a', 'approved')).toBe(once)
    expect(original[0]?.status).toBe('pending')
  })

  test('empty or fully resolved queues have no active approval', () => {
    expect(activeApproval([])).toBeUndefined()
    expect(approvalPosition([])).toBeUndefined()
    const done = resolveApproval(resolveApproval(queueOf('a', 'b'), 'a', 'approved'), 'b', 'cancelled')
    expect(activeApproval(done)).toBeUndefined()
    expect(approvalPosition(done)).toBeUndefined()
  })
})

describe('approval copy', () => {
  test('each action has its question and detail', () => {
    const target = { sessionId: 's1', title: 'Untitled' }
    expect(createApproval({ kind: 'delete-session', ...target }, '1')).toMatchObject({
      question: 'Delete this session?',
      detail: 'Untitled · s1',
      status: 'pending',
    })
    expect(createApproval({ kind: 'pause-sandbox', ...target }, '2')).toMatchObject({ question: 'Pause this sandbox?', detail: 'Untitled · s1' })
    expect(createApproval({ kind: 'destroy-sandbox', ...target }, '3')).toMatchObject({ question: 'Destroy this sandbox?', detail: 'Untitled · s1' })
    expect(run('4', 'git push origin main')).toMatchObject({ question: 'Run this command in the sandbox?', detail: 'git push origin main' })
  })
})

describe('command gate', () => {
  test('writes and pushes need approval', () => {
    for (const command of [
      'rm -rf build',
      'git push origin main',
      'git commit -m x',
      'git reset --hard',
      'mv a b',
      'chmod +x run.sh',
      'npm install left-pad',
      'bun add zod',
      'ls && rm a',
      'cat a > b',
      'find . -delete',
    ]) {
      expect(isNonReadonlyCommand(command), command).toBe(true)
    }
  })

  test('reads pass through', () => {
    for (const command of ['ls', 'ls -la', 'cat README.md', 'grep -r foo .', 'git status', 'git diff', 'git log --oneline', 'git show HEAD', 'ls 2>&1 | head']) {
      expect(isNonReadonlyCommand(command), command).toBe(false)
    }
  })

  test('composer text becomes a run-command request only for `$ ` plus a non-readonly command', () => {
    expect(approvalForComposer('  $ rm -rf .data  ', 's1', 'r1')).toMatchObject({
      id: 'r1',
      action: { kind: 'run-command', sessionId: 's1', command: 'rm -rf .data' },
      detail: 'rm -rf .data',
      status: 'pending',
    })
    expect(approvalForComposer('ls -la', 's1', 'r2')).toBeUndefined()
    expect(approvalForComposer('$ ls -la', 's1', 'r3')).toBeUndefined()
    expect(approvalForComposer('rm -rf .data', 's1', 'r4')).toBeUndefined()
  })
})

describe('agent approvals from message parts', () => {
  const part = (requestId: string, command: string) => ({ type: 'data-approval', id: requestId, data: { runId: 'run-1', requestId, approvalId: `ap-${requestId}`, question: 'Run this command?', command } })
  const messages = [
    { parts: [{ type: 'text' }, part('ui-1', 'touch a.txt')] },
    { parts: [part('ui-2', 'rm b.txt'), { type: 'data-approval', data: { runId: 'run-1' } }] },
  ]

  test('each unseen data-approval part becomes a pending run-command approval that knows where to answer', () => {
    expect(approvalsFromMessages(messages, 's1', new Set(['ui-1']))).toEqual([
      { id: 'ui-2', action: { kind: 'run-command', sessionId: 's1', command: 'rm b.txt', request: { runId: 'run-1', requestId: 'ui-2' } }, question: 'Run this command in the sandbox?', detail: 'rm b.txt', status: 'pending' },
    ])
  })

  test('a loaded transcript marks its approvals as seen, so none is asked again', () => {
    const seen = new Set(approvalPartIds(messages))
    expect([...seen]).toEqual(['ui-1', 'ui-2'])
    expect(approvalsFromMessages(messages, 's1', seen)).toEqual([])
  })
})
