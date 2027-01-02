import { Button, Icon, TextInput, focusRing } from '@bangent/ui'
import { breakpoint, color, radius, size, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { Link } from '@tanstack/react-router'
import { useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useStacked } from '../chat/use-stacked'
import { useI18n } from '../i18n/locale'
import { page } from '../page-styles'
import { availableSections } from './sections'
import type { SettingsLocation } from './sections'

const styles = create({
  shell: {
    position: 'fixed', inset: 0, height: '100dvh', display: 'flex', backgroundColor: color.surface,
    paddingInlineStart: 'env(safe-area-inset-left)', paddingInlineEnd: 'env(safe-area-inset-right)',
  },
  rail: {
    display: 'flex', flexDirection: 'column', flexShrink: 0, gap: space.lg, overflowY: 'auto',
    boxSizing: 'border-box', width: { default: '15rem', [breakpoint.stack]: '100%' },
    backgroundColor: { default: color.paper, [breakpoint.stack]: color.surface },
    paddingInline: space.lg, paddingBlockStart: `calc(${space.md} + env(safe-area-inset-top))`,
    paddingBlockEnd: `calc(${space.xl} + env(safe-area-inset-bottom))`,
  },
  back: {
    gap: space.sm, alignSelf: 'flex-start', paddingInline: space.sm, textDecorationLine: 'none',
    color: color.ink2, borderRadius: radius.md, backgroundColor: { default: 'transparent', ':hover': color.surface2 },
  },
  name: { paddingInline: space.sm },
  search: { position: 'relative' },
  lens: { position: 'absolute', insetInlineStart: space.md, insetBlock: 0, display: 'flex', alignItems: 'center', pointerEvents: 'none' },
  input: { paddingInlineStart: size.control, backgroundColor: { default: color.surface, [breakpoint.stack]: color.surface2 } },
  group: { marginBlockStart: space.xl, ':first-child': { marginBlockStart: space.xs } },
  caption: { margin: 0, paddingInline: space.sm, paddingBlockEnd: space.xs, fontSize: type.captionSize, lineHeight: type.captionLineHeight, color: color.ink3, fontWeight: type.controlWeight },
  item: {
    gap: space.md, color: color.ink2, whiteSpace: 'normal', overflowWrap: 'anywhere',
    minHeight: { default: size.control, [breakpoint.stack]: '3rem', '@media (pointer: coarse)': size.touchTarget },
    fontSize: { default: type.controlSize, [breakpoint.stack]: type.bodySize },
  },
  selected: { backgroundColor: color.surface, color: color.ink, fontWeight: type.headingWeight },
  next: { display: { default: 'none', [breakpoint.stack]: 'block' }, marginInlineStart: 'auto' },
  content: { flexGrow: 1, minWidth: 0, overflowY: 'auto', overscrollBehavior: 'contain' },
  hiddenOnPhone: { display: { default: 'block', [breakpoint.stack]: 'none' } },
  railDetail: { display: { default: 'flex', [breakpoint.stack]: 'none' } },
  document: { paddingBlockStart: { default: `calc(${space.x3l} + env(safe-area-inset-top))`, [breakpoint.stack]: `calc(${space.md} + env(safe-area-inset-top))` } },
  pop: { display: { default: 'none', [breakpoint.stack]: 'inline-flex' }, marginBlockEnd: space.lg },
  heading: { outline: 'none', overflowWrap: 'anywhere' },
})

export type SettingsNavigation = {
  location: SettingsLocation
  show: (next: SettingsLocation, drill?: boolean) => void
  close?: () => void
  back?: () => void
}

export function SettingsLayout({ location, show, close, back, computer, ready, children }: SettingsNavigation & {
  computer: boolean | undefined
  ready: boolean
  children: ReactNode
}) {
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const stacked = useStacked()
  const sections = availableSections(!!computer)
  const active = availableSections(computer ?? true).find(item => item.id === location.section) ?? sections[0]
  const needle = query.trim().toLocaleLowerCase()
  const matches = sections.filter(item => [item.id, t(item.label), t(item.group), ...item.keywords.map(key => t(key))]
    .some(label => label.toLocaleLowerCase().includes(needle)))
  const heading = useRef<HTMLHeadingElement>(null)
  const picked = useRef<HTMLButtonElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const drilled = !!location.section
  useLayoutEffect(() => {
    if (!ready) {return}
    if (scroll.current) {scroll.current.scrollTop = 0}
    if (stacked && !drilled) {picked.current?.focus({ preventScroll: true })}
    else {heading.current?.focus({ preventScroll: true })}
  }, [location.section, location.target, ready, stacked, drilled])

  return <main data-testid="settings-page" inert={!ready} {...props(styles.shell)}>
    <div {...props(styles.rail, drilled && styles.railDetail)}>
      {close ? <Button variant="quiet" style={styles.back} onClick={close}><Icon name="arrow-left" />{t('common.backToChat')}</Button> :
        <Link to="/" {...props(page.link, styles.back, focusRing.ring)}><Icon name="arrow-left" />{t('common.backToChat')}</Link>}
      <h1 {...props(page.title, styles.name)}>{t('common.settings')}</h1>
      <div {...props(styles.search)}>
        <TextInput hideLabel label={t('settings.search')} placeholder={t('settings.search')} value={query} style={styles.input}
          onChange={event => setQuery(event.target.value)} onKeyDown={event => {
            if (event.key === 'Escape') {setQuery('')}
            if (event.key === 'Enter' && matches.length && !event.nativeEvent.isComposing) {show({ section: matches[0].id }, stacked)}
          }} />
        <span {...props(styles.lens)}><Icon name="search" /></span>
      </div>
      <nav aria-label={t('common.settings')}>
        {!matches.length && <p role="status" {...props(styles.caption)}>{t('settings.noMatch')}</p>}
        {[...new Set(matches.map(item => item.group))].map(group => <div key={group} {...props(styles.group)}>
          <h2 {...props(styles.caption)}>{t(group)}</h2>
          {matches.filter(item => item.group === group).map(item => {
            const selected = !stacked && active.id === item.id
            return <Button key={item.id} variant="quiet" block data-testid={`settings-nav-${item.id}`}
              aria-current={selected ? 'page' : undefined} style={[styles.item, selected && styles.selected]}
              onClick={event => { picked.current = event.currentTarget; show({ section: item.id }, stacked) }}>
              <Icon name={item.icon} tone="inherit" />{t(item.label)}
              <span {...props(styles.next)}><Icon name="chevron-right" /></span>
            </Button>
          })}
        </div>)}
      </nav>
    </div>
    <div ref={scroll} {...props(styles.content, !drilled && styles.hiddenOnPhone)}>
      <div {...props(page.column, page.document, styles.document)}>
        <Button variant="quiet" style={styles.pop} onClick={() => back ? back() : show({})}><Icon name="arrow-left" />{t('common.settings')}</Button>
        <h2 ref={heading} tabIndex={-1} {...props(page.title, styles.heading)}>{t(active.label)}</h2>
        {children}
      </div>
    </div>
  </main>
}
