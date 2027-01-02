import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerTitle,
  DrawerTrigger,
} from '@ui-sdk/react/drawer'
import { create } from '@stylexjs/stylex'
import { useLayoutEffect, useRef } from 'react'
import type { KeyboardEvent, ReactElement, ReactNode, RefObject } from 'react'
import { Button } from './button'
import { cx } from './styles'
import { border, color, size, space, type } from './tokens.stylex'

interface SheetBaseProps {
  side?: 'start' | 'end'
  title: string
  closeLabel: string
  children?: ReactNode
  /** Pinned below the scrolling body, for actions that belong to every page. */
  footer?: ReactNode
  open?: boolean
  onOpenChange?: (open: boolean) => void
  navigation?: boolean
  /** An action in the new foreground layer that returns to this sheet during exit. */
  returnControl?: RefObject<HTMLButtonElement | null>
  onOpenChangeComplete?: (open: boolean) => void
  testIds?: { trigger?: string; popup?: string; close?: string }
}

export type SheetProps = SheetBaseProps & ({ triggerLabel: string; trigger?: never } | { trigger: ReactElement; triggerLabel?: never })

const styles = create({
  backdrop: {
    backgroundColor: color.scrim,
  },
  popup: {
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    gap: space.lg,
    width: `min(${size.sheetWidth}, 100%)`,
    height: '100dvh',
    maxHeight: '100dvh',
    padding: space.xl,
    overflow: 'hidden',
    borderWidth: 0,
    borderStyle: 'solid',
    borderColor: color.hairline,
    backgroundColor: color.paper,
    color: color.ink,
    outline: 'none',
  },
  navigation: {
    width: 'min(23rem, 91vw)', paddingInline: space.lg, paddingBlockStart: `calc(${space.lg} + env(safe-area-inset-top))`,
    paddingBlockEnd: `calc(${space.md} + env(safe-area-inset-bottom))`, gap: space.md,
  },
  start: { borderInlineEndWidth: border.hairline },
  end: { borderInlineStartWidth: border.hairline },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.lg,
  },
  title: {
    margin: 0,
    fontSize: type.headingSize,
    lineHeight: type.headingLineHeight,
    letterSpacing: type.headingTracking,
    fontWeight: type.headingWeight,
  },
  content: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.lg,
    flexGrow: 1,
    minHeight: 0,
  },
  body: {
    display: 'flex',
    flexDirection: 'column',
    flexGrow: 1,
    minHeight: 0,
    overflowY: 'auto',
    overscrollBehavior: 'contain',
  },
  footer: {
    display: 'flex',
    flexDirection: 'column',
    flexShrink: 0,
  },
})

const navigationPhysics = { response: 0.16 }

export function Sheet({ trigger, triggerLabel, side = 'end', title, closeLabel, children, footer, open, onOpenChange, navigation, returnControl, onOpenChangeComplete, testIds = {} }: SheetProps) {
  const opener = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const backdrop = useRef<HTMLDivElement>(null)
  const reverse = useRef<{ translate: string; opacity: string } | null>(null)
  const onToggleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (navigation && event.key === 'Enter' && event.repeat) {event.preventDefault()}
  }
  const change = (next: boolean) => {
    // The SDK normally starts every opening off screen, even while still sliding out.
    if (navigation && next && popup.current && backdrop.current) {
      reverse.current = { translate: getComputedStyle(popup.current).translate, opacity: getComputedStyle(backdrop.current).opacity }
    }
    onOpenChange?.(next)
  }
  useLayoutEffect(() => {
    if (!navigation) {return}
    const from = reverse.current
    reverse.current = null
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    if (!reduced && !(open && from)) {return}
    // Finish both SDK tracks together. A press during its reduced-motion fade
    // would otherwise pick up the invisible horizontal spring as a drag.
    queueMicrotask(() => {
      for (const node of [popup.current, backdrop.current]) {
        for (const animation of node?.getAnimations() ?? []) {animation.finish()}
      }
      if (!reduced && open && from) {
        const motion = { duration: 140, easing: 'ease-out' }
        popup.current?.animate({ translate: [from.translate, '0'] }, motion)
        backdrop.current?.animate({ opacity: [from.opacity, '1'] }, motion)
      }
    })
  }, [navigation, open])
  useLayoutEffect(() => {
    const sheet = popup.current
    if (!navigation || open || !sheet) {return}
    // The exiting sheet is inert. Capture a covered press on a neutral target
    // through release, even if the sheet unmounts before the pointer comes up.
    const guard = new AbortController()
    // A disabled editor can remember a press without a click. The compositor may move
    // the sheet before dispatch: keep the bounds from the last completed frame at press time.
    let bounds = sheet.getBoundingClientRect()
    const frames = [{ at: 0, bounds }]
    const sample = () => {
      if (bounds.left !== frames[0].bounds.left) {frames.unshift({ at: performance.now(), bounds })}
      if (bounds.right <= 0 || bounds.left >= innerWidth) {return}
      bounds = sheet.getBoundingClientRect()
      frame = requestAnimationFrame(sample)
    }
    let frame = requestAnimationFrame(sample)
    guard.signal.addEventListener('abort', () => cancelAnimationFrame(frame))
    const block = (event: PointerEvent | TouchEvent) => {
      const point = 'changedTouches' in event ? event.changedTouches[0] : event
      const path = event.composedPath()
      if (!point || (opener.current && path.includes(opener.current))) {return}
      const control = returnControl?.current
      if (control?.isConnected && path.includes(control) && !control.closest(':disabled, [inert], [hidden], [aria-hidden="true"], [data-ending-style]')) {return}
      const covers = ({ left, right, top, bottom }: DOMRect) =>
        point.clientX >= left && point.clientX < right && point.clientY >= top && point.clientY < bottom
      if (!covers(sheet.getBoundingClientRect())) {
        const target = event.target
        if (!target || !('tagName' in target) || target.tagName !== 'TEXTAREA' || !('disabled' in target) || target.disabled !== true) {return}
        const pressed = frames.find(item => item.at <= event.timeStamp)
        if (!pressed || !covers(pressed.bounds)) {return}
      }
      event.preventDefault()
      event.stopPropagation()
      if ('pointerId' in event) {document.documentElement.setPointerCapture(event.pointerId)}
    }
    const options = { capture: true, passive: false, signal: guard.signal }
    document.addEventListener('pointerdown', block, options)
    document.addEventListener('touchstart', block, options)
    void Promise.allSettled(sheet.getAnimations().map(animation => animation.finished)).then(() => guard.abort())
    return () => guard.abort()
  }, [navigation, open, returnControl])
  return (
    <Drawer side={side} open={open} onOpenChange={onOpenChange ? change : undefined} onOpenChangeComplete={onOpenChangeComplete} physics={navigation ? navigationPhysics : undefined} preventEdgeSwipe>
      <DrawerTrigger ref={opener} data-testid={testIds.trigger} onKeyDown={onToggleKeyDown} render={trigger ?? <Button>{triggerLabel}</Button>} />
      <DrawerBackdrop ref={backdrop} className={cx(styles.backdrop)} />
      <DrawerContent ref={popup} data-testid={testIds.popup} className={cx(styles.popup, navigation && styles.navigation, side === 'start' ? styles.start : styles.end)}>
        <div className={cx(styles.content)}>
          <div className={cx(styles.header)}>
            <DrawerTitle className={cx(styles.title)}>{title}</DrawerTitle>
            <DrawerClose data-testid={testIds.close} onKeyDown={onToggleKeyDown} render={<Button variant="quiet" />}>
              {closeLabel}
            </DrawerClose>
          </div>
          <div className={cx(styles.body)}>{children}</div>
          {footer === undefined ? null : <div className={cx(styles.footer)}>{footer}</div>}
        </div>
      </DrawerContent>
    </Drawer>
  )
}
