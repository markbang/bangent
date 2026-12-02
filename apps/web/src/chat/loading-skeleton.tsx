import { visuallyHidden } from '@bangent/ui'
import { color, radius, space } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'

const styles = create({
  rows: { display: 'grid', gap: space.lg, paddingBlock: space.sm, paddingInline: space.sm },
  transcript: { display: 'grid', gap: space.xl },
  reply: { display: 'grid', gap: space.sm },
  line: { display: 'block', height: '0.75rem', borderRadius: radius.pill, backgroundColor: color.surface2 },
  short: { width: '38%' },
  medium: { width: '62%' },
  long: { width: '83%' },
  prompt: { width: '42%', height: '2.5rem', borderRadius: radius.md, justifySelf: 'end', backgroundColor: color.surface2 },
})

export function LoadingStatus({ loading, label }: { loading: boolean; label: string }) {
  return <span role="status" {...props(visuallyHidden.root)}>{loading ? label : ''}</span>
}

export function LoadingSkeleton({ kind }: { kind: 'sessions' | 'transcript' }) {
  return kind === 'sessions' ? (
      <div aria-hidden="true" data-testid="sessions-skeleton" {...props(styles.rows)}>
        <span {...props(styles.line, styles.long)} />
        <span {...props(styles.line, styles.medium)} />
        <span {...props(styles.line, styles.long)} />
        <span {...props(styles.line, styles.short)} />
      </div>
    ) : (
      <div aria-hidden="true" data-testid="transcript-skeleton" {...props(styles.transcript)}>
        <span {...props(styles.prompt)} />
        <div {...props(styles.reply)}>
          <span {...props(styles.line, styles.long)} />
          <span {...props(styles.line, styles.long)} />
          <span {...props(styles.line, styles.medium)} />
        </div>
      </div>
    )
}
