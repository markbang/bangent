import { Button } from '@bangent/ui'
import { border, color, space, type } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'
import { activeApproval, approvalPosition, type ApprovalQueue, type ApprovalRequest, type ApprovalStatus } from './approvals'

export type ApprovalResolution = Exclude<ApprovalStatus, 'pending'>

export interface ApprovalStackProps {
  queue: ApprovalQueue
  onResolve: (request: ApprovalRequest, status: ApprovalResolution) => void
}

const statusLabel: Record<ApprovalResolution, string> = { approved: 'Approved', cancelled: 'Cancelled' }

const styles = stylex.create({
  stack: {
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
    margin: 0,
    padding: 0,
    listStyle: 'none',
    borderTopWidth: border.hairline,
    borderTopStyle: 'solid',
    borderTopColor: color.hairline,
    borderBottomWidth: border.hairline,
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
  },
  record: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.xs,
    minWidth: 0,
    paddingBlock: space.md,
  },
  compact: {
    paddingBlock: space.sm,
  },
  head: {
    display: 'flex',
    alignItems: 'baseline',
    gap: space.md,
    minWidth: 0,
  },
  question: {
    flexGrow: 1,
    minWidth: 0,
    margin: 0,
    fontSize: type.bodySize,
    lineHeight: type.bodyLineHeight,
    color: color.ink,
  },
  resolvedQuestion: {
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
  },
  position: {
    flexShrink: 0,
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
    color: color.ink3,
  },
  detail: {
    margin: 0,
    minWidth: 0,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
    color: color.ink,
  },
  actions: {
    display: 'flex',
    gap: space.lg,
  },
  status: {
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
  },
})

export function ApprovalStack({ queue, onResolve }: ApprovalStackProps) {
  if (queue.length === 0) return null
  const active = activeApproval(queue)
  const position = approvalPosition(queue)
  return (
    <ol data-testid="approval-stack" aria-live="off" {...stylex.props(styles.stack)}>
      {queue.map((request) => {
        if (request.status !== 'pending') {
          return (
            <li key={request.id} data-testid="approval" {...stylex.props(styles.record, styles.compact)}>
              <div {...stylex.props(styles.head)}>
                <p data-testid="approval-question" {...stylex.props(styles.question, styles.resolvedQuestion)}>
                  {request.question}
                </p>
                <span data-testid="approval-status" {...stylex.props(styles.status)}>
                  {statusLabel[request.status]}
                </span>
              </div>
              <p data-testid="approval-detail" {...stylex.props(styles.detail)}>
                {request.detail}
              </p>
            </li>
          )
        }
        if (request !== active) return null
        return (
          <li
            key={request.id}
            data-testid="approval"
            data-active=""
            {...stylex.props(styles.record)}
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return
              event.preventDefault()
              onResolve(request, 'cancelled')
            }}
          >
            <div {...stylex.props(styles.head)}>
              <p data-testid="approval-question" {...stylex.props(styles.question)}>
                {request.question}
              </p>
              {position && position.total > 1 ? (
                <span data-testid="approval-position" {...stylex.props(styles.position)}>
                  {position.current}/{position.total}
                </span>
              ) : null}
            </div>
            <p data-testid="approval-detail" {...stylex.props(styles.detail)}>
              {request.detail}
            </p>
            <div {...stylex.props(styles.actions)}>
              <Button variant="quiet" data-testid="approval-approve" autoFocus onClick={() => onResolve(request, 'approved')}>
                Approve
              </Button>
              <Button variant="quiet" data-testid="approval-cancel" onClick={() => onResolve(request, 'cancelled')}>
                Cancel
              </Button>
            </div>
          </li>
        )
      })}
    </ol>
  )
}
