import type { MemoryExcerpt } from '@bangent/sdk'
import { Button, Dialog, focusRing, Icon } from '@bangent/ui'
import { border, color, size, space } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useId, useLayoutEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import { useI18n } from '../i18n/locale'
import { page } from '../page-styles'
import { CommitButton } from './commit-button'
import { decision } from './decision-styles'
import { sourceLink } from './first-memory'
import { memoryFact, memoryGroups } from './memory-text'
import type { Choice } from './project-memory'

const layout = create({
  body: { gap: space.xl },
  list: { marginBlockStart: space.sm, gap: space.md },
  row: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: space.xs },
  text: { margin: 0, whiteSpace: 'pre-wrap' },
  detail: { marginBlockStart: space.xs },
  credit: { display: 'grid', gridTemplateColumns: `minmax(${size.touchTarget}, 1fr) auto`, gap: space.md, alignItems: 'center' },
  link: { minWidth: size.touchTarget, maxWidth: '100%', justifySelf: 'start', gap: space.xs, paddingInline: 0, paddingBlock: space.xs },
  title: { minWidth: 0, overflowWrap: 'anywhere' },
  footer: {
    width: '100%',
    paddingBlockStart: space.lg,
    borderTopWidth: border.hairline,
    borderTopStyle: 'solid',
    borderTopColor: color.hairline,
  },
  leading: { marginInlineEnd: 'auto' },
  confirm: { minHeight: size.touchTarget },
})

export function MemorySummary({ text }: { text: string }) {
  const { t } = useI18n()
  return <>{[...memoryGroups(text)].map(([name, facts]) => <section key={name}>
    <h3 {...props(page.heading)}>{t(name)}</h3>
    {facts.map((line, index) => <p key={index} dir="auto" {...props(layout.text, layout.detail)}>{line}</p>)}
  </section>)}</>
}

export function Excerpts({ title, rows, restore, onForget, onVisit }: {
  title: string
  rows: ReadonlyArray<MemoryExcerpt>
  restore?: Choice
  onForget?: (item: MemoryExcerpt) => void
  onVisit: (id: string) => void
}) {
  const { t } = useI18n()
  const heading = useId()
  if (!rows.length) {return null}
  return <section>
    <h3 id={heading} {...props(page.heading)}>{title}</h3>
    <ul role="list" {...props(decision.list, decision.body, layout.list)}>
      {rows.map((item, index) => {
        const link = sourceLink(item, t('memory.untitled'))
        const excerpt = `${heading}-${index}`
        return <li key={`${item.source}:${item.at}:${index}`} {...props(layout.row)}>
          <p id={excerpt} dir="auto" {...props(layout.text)}>{memoryFact(item.excerpt)}</p>
          {link ? <div {...props(layout.credit)}>
            <a href={link.href} onClick={event => {
              if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {return}
              event.preventDefault()
              onVisit(link.href.split('/')[2])
            }} {...props(page.link, layout.link, focusRing.ring)}>
              <bdi {...props(layout.title)}>{link.title}</bdi><Icon name="arrow-up-right" tone="inherit" />
            </a>
            {onForget ? <Button variant="quiet" autoFocus={restore === item} aria-label={t('memory.forgetNamed', { title: link.title })}
              aria-describedby={`${heading} ${excerpt}`} onClick={() => onForget(item)}>
              {t('memory.forget')}
            </Button> : null}
          </div> : null}
        </li>
      })}
    </ul>
  </section>
}

type Props = {
  title: string
  project: string
  review?: Choice
  restore?: Choice
  saving?: boolean
  canClear: boolean
  focusClose?: boolean
  close: () => void
  clear: () => void
  confirm: () => void
  children: ReactNode
}

export function MemoryReview({ title, project, review, restore, saving, canClear, focusClose, close, clear, confirm, children }: Props) {
  const { t } = useI18n()
  const question = useId()
  const top = useRef<HTMLDivElement>(null)
  const progress = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    if (review || focusClose) {top.current?.scrollIntoView({ block: 'start' })}
    if (saving) {progress.current?.focus()}
  }, [review, focusClose, saving])
  return <Dialog panel open title={title} onOpenChange={open => {if (!open && !saving) {close()}}}
    actions={review ? <>
      <CommitButton key="confirm" variant="line" style={[decision.button, decision.danger, layout.confirm, layout.leading]} disabled={saving}
        aria-describedby={question} onClick={confirm}>
        {t(review === 'clear' ? 'memory.confirmClear' : 'memory.confirmForget')}
      </CommitButton>
      <Button key="cancel" style={[decision.button, layout.confirm]} disabled={saving} autoFocus aria-describedby={question} onClick={close}>
        {t('common.cancel')}
      </Button>
    </> : <div {...props(decision.actions, canClear && layout.footer)}>
      {canClear ? <Button key="clear" style={[decision.button, decision.remove, layout.leading]} autoFocus={restore === 'clear'} onClick={clear}>
        {t('memory.clear')}
      </Button> : null}
      <Button key="close" style={decision.button} autoFocus={focusClose} onClick={close}>{t('common.close')}</Button>
    </div>}>
    <div ref={top} {...props(decision.body, layout.body)}>
      {review ? <div id={question} aria-busy={saving} {...props(decision.body)}>
        {review === 'clear' ? <div>{t('memory.askClear', { project })}</div> : <>
          <div>{t('memory.askForget')}</div>
          <blockquote {...props(decision.context)}>
            <strong><bdi>{sourceLink(review, t('memory.untitled'))?.title}</bdi></strong>
            <p dir="auto" {...props(layout.text, layout.detail)}>{memoryFact(review.excerpt)}</p>
          </blockquote>
        </>}
        <p {...props(decision.scope)}>{t('memory.impact')}</p>
      </div> : children}
      {saving ? <span role="status" tabIndex={-1} ref={progress}>{t('memory.saving')}</span> : null}
    </div>
  </Dialog>
}
