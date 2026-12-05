import { Button, IconButton, visuallyHidden } from '@bangent/ui'
import { border, color, radius, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useI18n } from '../i18n/locale'
import { page } from '../page-styles'
import type { useMarkdownExport } from './use-markdown-export'

const styles = create({
  position: {
    position: 'absolute',
    insetBlockStart: space.xs,
    insetInline: 0,
    zIndex: 3,
    display: 'flex',
    justifyContent: 'flex-end',
    pointerEvents: 'none',
  },
  status: {
    display: 'flex',
    alignItems: 'center',
    gap: space.xs,
    paddingInlineStart: space.md,
    paddingInlineEnd: space.xs,
    borderWidth: border.hairline,
    borderStyle: 'solid',
    borderColor: color.hairline,
    borderRadius: radius.sm,
    backgroundColor: color.surface,
    color: color.ink2,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    pointerEvents: 'auto',
  },
  error: { color: color.bad },
  writing: { padding: space.md },
})

export function MarkdownExportStatus({ feedback, start, cancel, dismiss }: ReturnType<typeof useMarkdownExport>) {
  const { t } = useI18n()
  return (
    <div {...props(page.column, styles.position)}>
      <div {...props(feedback ? styles.status : visuallyHidden.root, feedback?.phase === 'writing' && styles.writing)}>
        <span role="status" data-testid={feedback && 'export-feedback'} {...props(feedback?.phase === 'error' && styles.error)}>
          {feedback && t(feedback.text)}
        </span>
        {feedback?.phase === 'reading' ? <Button variant="quiet" onClick={cancel}>{t('common.cancel')}</Button> : null}
        {feedback?.phase === 'error' || feedback?.phase === 'cancelled' ? (
          <Button variant="quiet" onClick={() => start(feedback.mode)}>{t('common.retry')}</Button>
        ) : null}
        {feedback && feedback.phase !== 'reading' && feedback.phase !== 'writing' ? (
          <IconButton name="x" label={t('export.dismiss')} onClick={dismiss} />
        ) : null}
      </div>
    </div>
  )
}
