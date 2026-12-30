import { Button } from '@bangent/ui'
import { border, breakpoint, color, radius, shadow, space, type } from '@bangent/ui/tokens.stylex'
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
    width: 10,
    height: 2,
    borderRadius: radius.pill,
    backgroundColor: color.ink3,
    transitionProperty: 'width, background-color',
    transitionDuration: '120ms',
  },
  dashActive: { width: 18, backgroundColor: color.ink },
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
    borderRadius: radius.lg,
    backgroundColor: color.surface,
    boxShadow: shadow.menu,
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
type Preview = { key: string; text: string }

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
export function ScrollRail({ container, onJump }: { container: RefObject<HTMLDivElement | null>; onJump: (top: number) => void }) {
  const { t } = useI18n()
  const { layout, elements } = useTurns(container)
  const [hovered, setHovered] = useState<(Preview & { position: number }) | null>(null)
  const [focused, setFocused] = useState<Preview | null>(null)
  const { turns, scrollTop, height, clientHeight } = layout
  if (turns.length < 2 || height <= clientHeight + 1) {return null}

  // Keep the pointer on its target as replies grow. Scale each side separately so turns stay in order.
  const held = hovered && turns.find(turn => turn.key === hovered.key)
  const percent = (top: number) => {
    if (!held || !hovered) {return Math.min(100, Math.max(0, (top / height) * 100))}
    if (top === held.top) {return hovered.position}
    if (top < held.top) {return hovered.position * top / held.top}
    return hovered.position + (100 - hovered.position) * (top - held.top) / (height - held.top)
  }
  let current = -1
  turns.forEach((turn, index) => {
    if (turn.top <= scrollTop + 32) {current = index}
  })
  // At the end of the conversation the interesting turn is the last one, even when its prompt sits above the fold.
  if (scrollTop + clientHeight >= height - 4) {current = turns.length - 1}
  else if (current < 0) {current = 0}
  const elementFor = (turn: Turn) => elements.current.find(element => element.dataset.turn === turn.key)
  const jump = (turn: Turn) => {
    const node = container.current
    const target = elementFor(turn)
    if (!node || !target) {return}
    onJump(node.scrollTop + target.getBoundingClientRect().top - node.getBoundingClientRect().top - 8)
  }
  const describe = (turn: Turn) => ({ key: turn.key, text: (elementFor(turn)?.innerText ?? '').replaceAll(/\n{2,}/g, '\n').trim().slice(0, 240) })
  const active = held ? hovered : focused
  const previewIndex = active ? turns.findIndex(turn => turn.key === active.key) : -1
  const preview = previewIndex < 0 ? 0 : percent(turns[previewIndex].top)
  const anchor = preview < 15 ? 'translateY(0)' : preview > 55 ? 'translateY(-100%)' : 'translateY(-50%)'
  return (
    <nav aria-label={t('transcript.map')} {...props(styles.rail)}>
      {turns.map((turn, index) => (
        <span key={turn.key} {...props(styles.mark)} style={{ top: `${percent(turn.top)}%` }}>
          <Button
            variant="quiet"
            style={styles.hit}
            aria-label={t('transcript.gotoTurn', { index: index + 1 })}
            onMouseEnter={() => setHovered({ ...describe(turn), position: percent(turn.top) })}
            onMouseLeave={() => setHovered(null)}
            onFocus={event => {
              if (!event.currentTarget.matches(':focus-visible')) {return}
              setHovered(null)
              setFocused(describe(turn))
            }}
            onBlur={() => setFocused(null)}
            onClick={() => jump(turn)}
          >
            <span aria-hidden="true" {...props(styles.dash, (index === current || index === previewIndex) && styles.dashActive)} />
          </Button>
        </span>
      ))}
      {active && previewIndex >= 0 ? (
        <div aria-hidden="true" {...props(styles.card)} style={{ top: `${preview}%`, transform: anchor }}>
          <p {...props(styles.cardText)}>{active.text || t('transcript.gotoTurn', { index: previewIndex + 1 })}</p>
        </div>
      ) : null}
    </nav>
  )
}
