import { color, radius } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'

const styles = create({
  thumb: {
    position: 'absolute',
    insetInlineEnd: 3,
    width: 6,
    borderRadius: radius.pill,
    backgroundColor: color.ink3,
    opacity: 0,
    pointerEvents: 'none',
    transitionProperty: 'opacity',
    transitionDuration: '160ms',
  },
  shown: { opacity: 1 },
})

const fadeMs = 700

/** A scrollbar that is only there while the reader scrolls: the platform bar is hidden, so the pill fades in and out. */
export function ScrollThumb({ container, testId }: { container: RefObject<HTMLElement | null>; testId: string }) {
  const [thumb, setThumb] = useState<{ top: number; height: number } | null>(null)
  const [shown, setShown] = useState(false)
  const fade = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    const node = container.current
    if (!node) {return}
    const measure = () => {
      const overflow = node.scrollHeight - node.clientHeight
      if (overflow <= 1) {
        setThumb(null)
        return
      }
      const height = Math.max(24, (node.clientHeight / node.scrollHeight) * node.clientHeight)
      setThumb({ top: (node.scrollTop / overflow) * (node.clientHeight - height), height })
    }
    const onScroll = () => {
      measure()
      setShown(true)
      clearTimeout(fade.current)
      fade.current = setTimeout(() => setShown(false), fadeMs)
    }
    const resize = new ResizeObserver(measure)
    resize.observe(node)
    const content = new MutationObserver(measure)
    content.observe(node, { childList: true, subtree: true })
    measure()
    node.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      node.removeEventListener('scroll', onScroll)
      resize.disconnect()
      content.disconnect()
      clearTimeout(fade.current)
    }
  }, [container])

  if (thumb === null) {return null}
  return (
    <div
      aria-hidden="true"
      data-testid={testId}
      data-shown={shown}
      {...props(styles.thumb, shown && styles.shown)}
      style={{ top: thumb.top, height: thumb.height }}
    />
  )
}
