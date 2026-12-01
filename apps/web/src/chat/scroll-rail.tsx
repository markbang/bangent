import { Button } from '@bangent/ui'
import { border, breakpoint, color, radius, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { useI18n } from '../i18n/locale'

const styles = create({
  rail: {
    position: 'absolute',
    insetBlock: space.lg,
    insetInlineStart: space.sm,
    width: 20,
    zIndex: 1,
    display: { default: 'block', [breakpoint.stack]: 'none' },
  },
  track: {
    position: 'absolute',
    insetBlock: 0,
    insetInlineStart: 3,
    borderInlineStartWidth: border.hairline,
    borderInlineStartStyle: 'dotted',
    borderInlineStartColor: color.ink3,
    opacity: 0.45,
  },
  mark: {
    position: 'absolute',
    insetInlineStart: 0,
    width: 20,
    height: 12,
    transform: 'translateY(-50%)',
  },
  hit: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-start',
    width: 20,
    height: 12,
    minWidth: 0,
    minHeight: 0,
    paddingInline: 0,
    paddingBlock: 0,
    margin: 0,
    borderWidth: 0,
    borderRadius: 0,
    backgroundColor: 'transparent',
    ':hover': { backgroundColor: 'transparent' },
    ':active': { backgroundColor: 'transparent' },
  },
  dash: {
    display: 'block',
    width: 8,
    height: 2,
    borderRadius: radius.pill,
    backgroundColor: color.ink3,
    transitionProperty: 'width, background-color',
    transitionDuration: '120ms',
  },
  dashActive: { width: 16, backgroundColor: color.ink },
  card: {
    position: 'absolute',
    insetInlineStart: 22,
    width: '17.5rem',
    maxWidth: 'min(17.5rem, 45vw)',
    paddingBlock: space.sm,
    paddingInline: space.md,
    borderWidth: border.hairline,
    borderStyle: 'solid',
    borderColor: color.hairline,
    borderRadius: radius.md,
    backgroundColor: color.surface2,
    pointerEvents: 'none',
  },
  cardText: {
    margin: 0,
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 4,
    overflow: 'hidden',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink2,
    textAlign: 'start',
  },
})

type Turn = { key: string; top: number }

type Layout = { turns: Array<Turn>; scrollTop: number; height: number; clientHeight: number }

const empty: Layout = { turns: [], scrollTop: 0, height: 0, clientHeight: 0 }

/** Follows the transcript's turns and scroll position so the rail can draw them. */
function useTurns(container: RefObject<HTMLDivElement | null>) {
  const elements = useRef<Array<HTMLElement>>([])
  const [layout, setLayout] = useState<Layout>(empty)
  useEffect(() => {
    const node = container.current
    if (!node) {return}
    let frame = 0
    let watched: Element | null = null
    const measure = () => {
      frame = 0
      const content = node.firstElementChild
      if (content && content !== watched) {
        if (watched) {resize.unobserve(watched)}
        watched = content
        resize.observe(content)
      }
      const turns = Array.from(node.querySelectorAll<HTMLElement>('[data-turn]'))
      elements.current = turns
      const base = node.getBoundingClientRect().top - node.scrollTop
      const next: Layout = {
        turns: turns.map((element) => ({ key: element.dataset.turn ?? '', top: element.getBoundingClientRect().top - base })),
        scrollTop: node.scrollTop,
        height: node.scrollHeight,
        clientHeight: node.clientHeight,
      }
      setLayout((prev) => same(prev, next) ? prev : next)
    }
    const schedule = () => {
      if (frame === 0) {frame = requestAnimationFrame(measure)}
    }
    const resize = new ResizeObserver(schedule)
    resize.observe(node)
    schedule()
    node.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule)
    const mutations = new MutationObserver(schedule)
    mutations.observe(node, { childList: true, subtree: true, characterData: true })
    return () => {
      if (frame !== 0) {cancelAnimationFrame(frame)}
      node.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      resize.disconnect()
      mutations.disconnect()
    }
  }, [container])
  return { layout, elements }
}

function same(a: Layout, b: Layout): boolean {
  return a.scrollTop === b.scrollTop
    && a.height === b.height
    && a.clientHeight === b.clientHeight
    && a.turns.length === b.turns.length
    && a.turns.every((turn, index) => turn.key === b.turns[index].key && Math.abs(turn.top - b.turns[index].top) < 0.5)
}

/** A quiet map of the conversation in the left gutter: hover previews a turn, click goes there. */
export function ScrollRail({ container }: { container: RefObject<HTMLDivElement | null> }) {
  const { t } = useI18n()
  const { layout, elements } = useTurns(container)
  const [hovered, setHovered] = useState<{ index: number; text: string } | null>(null)
  const { turns, scrollTop, height, clientHeight } = layout
  if (turns.length < 2 || height <= clientHeight + 1) {return null}

  const percent = (top: number) => Math.min(100, Math.max(0, (top / height) * 100))
  let current = -1
  turns.forEach((turn, index) => {
    if (turn.top <= scrollTop + 32) {current = index}
  })
  // At the end of the conversation the interesting turn is the last one, even when its prompt sits above the fold.
  if (scrollTop + clientHeight >= height - 4) {current = turns.length - 1}
  else if (current < 0) {current = 0}
  const jump = (index: number) => {
    const node = container.current
    const target = elements.current[index]
    if (!node || !target) {return}
    node.scrollTo({ top: node.scrollTop + target.getBoundingClientRect().top - node.getBoundingClientRect().top - 8, behavior: 'smooth' })
  }
  const previewTurn = (index: number) => setHovered({ index, text: (elements.current[index]?.innerText ?? '').replaceAll(/\n{2,}/g, '\n').trim().slice(0, 240) })
  const preview = hovered ? percent(turns[hovered.index].top) : 0
  const anchor = preview < 15 ? 'translateY(0)' : preview > 55 ? 'translateY(-100%)' : 'translateY(-50%)'
  return (
    <nav aria-label={t('transcript.map')} {...props(styles.rail)}>
      <div aria-hidden="true" {...props(styles.track)} />
      {turns.map((turn, index) => (
        <span key={turn.key} {...props(styles.mark)} style={{ top: `${percent(turn.top)}%` }}>
          <Button
            variant="quiet"
            style={styles.hit}
            aria-label={t('transcript.gotoTurn', { index: index + 1 })}
            onMouseEnter={() => previewTurn(index)}
            onMouseLeave={() => setHovered(null)}
            onFocus={() => previewTurn(index)}
            onBlur={() => setHovered(null)}
            onClick={() => jump(index)}
          >
            <span aria-hidden="true" {...props(styles.dash, (index === current || index === hovered?.index) && styles.dashActive)} />
          </Button>
        </span>
      ))}
      {hovered ? (
        <div aria-hidden="true" {...props(styles.card)} style={{ top: `${preview}%`, transform: anchor }}>
          <p {...props(styles.cardText)}>{hovered.text || t('transcript.gotoTurn', { index: hovered.index + 1 })}</p>
        </div>
      ) : null}
    </nav>
  )
}
