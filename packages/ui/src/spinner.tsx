import { create, keyframes, props as stylexProps } from '@stylexjs/stylex'
import type { CSSProperties } from 'react'
import { size } from './tokens.stylex'

/** A 3×3 dot lattice that moves instead of spinning a ring: the loader of the whole app. */

export type SpinnerPattern = 'orbit' | 'pulse' | 'breathe'

export interface SpinnerProps {
  /** Announced to assistive tech. Callers that already name the state hide this one with aria-hidden. */
  label?: string
  pattern?: SpinnerPattern
}

const reducedMotion = '@media (prefers-reduced-motion: reduce)'

const floor = 0.3

/** One highlight travels around the eight perimeter dots; the centre stays quiet. */
const orbit = keyframes({
  '0%': { opacity: 1 },
  '50%': { opacity: floor },
  '100%': { opacity: floor },
})

/** A ring leaves the centre, turns as it arrives, and dies at the corners. */
const pulse = keyframes({
  '0%': { opacity: 1 },
  '100%': { opacity: floor },
})

/** The whole lattice breathes at once: the model is thinking, nothing is waiting on a tool. */
const breathe = keyframes({
  '0%': { opacity: 0.9 },
  '50%': { opacity: 0.3 },
  '100%': { opacity: 0.9 },
})

const duration: Record<SpinnerPattern, number> = { orbit: 1000, pulse: 1600, breathe: 2000 }

const styles = create({
  root: {
    display: 'inline-grid',
    gridTemplateColumns: 'repeat(3, 1fr)',
    gridAutoRows: '1fr',
    gap: size.dotGap,
    inlineSize: size.icon,
    blockSize: size.icon,
    flexShrink: 0,
    color: 'inherit',
  },
  dot: {
    borderRadius: '50%',
    backgroundColor: 'currentColor',
    opacity: floor,
  },
  orbit: {
    animationName: { default: orbit, [reducedMotion]: 'none' },
    animationDuration: '1000ms',
    animationTimingFunction: 'linear',
    animationIterationCount: 'infinite',
  },
  pulse: {
    animationName: { default: pulse, [reducedMotion]: 'none' },
    animationDuration: '1600ms',
    animationTimingFunction: 'ease-out',
    animationIterationCount: 'infinite',
  },
  breathe: {
    animationName: { default: breathe, [reducedMotion]: 'none' },
    animationDuration: '2000ms',
    animationTimingFunction: 'ease-in-out',
    animationIterationCount: 'infinite',
  },
})

type Cell = { x: number; y: number; step: number; radius: number; angle: number }

/** Clockwise from the top-left corner, then the centre: the order an orbit steps through. */
const cells: ReadonlyArray<Cell> = [
  { x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 1 },
  { x: 2, y: 2 }, { x: 1, y: 2 }, { x: 0, y: 2 }, { x: 0, y: 1 }, { x: 1, y: 1 },
].map(({ x, y }, step) => ({
  x,
  y,
  step: step / 8,
  radius: Math.hypot(x - 1, y - 1) / Math.SQRT2,
  angle: Math.atan2(y - 1, x - 1) / (2 * Math.PI) + 0.5,
}))

/** Every dot animates on its own beat: the lattice must never freeze into a flat grid. */
function phase(pattern: SpinnerPattern, cell: Cell): number {
  switch (pattern) {
    case 'orbit': return cell.step
    case 'pulse': return 0.5 * cell.radius + 0.5 * cell.angle
    case 'breathe': return cell.step
  }
}

/** The frame a still loader shows: the same gradient, frozen where the animation would be. */
function still(pattern: SpinnerPattern, cell: Cell): number {
  switch (pattern) {
    case 'orbit': return floor + (1 - floor) * Math.max(0, 1 - cell.step / 0.5)
    case 'pulse': return floor + (1 - floor) * (1 - phase('pulse', cell))
    case 'breathe': return 0.55
  }
}

export function Spinner({ label = 'Loading', pattern = 'orbit' }: SpinnerProps) {
  return (
    <span role="img" aria-label={label} {...stylexProps(styles.root)}>
      {cells.map((cell) => {
        const idle = pattern === 'orbit' && cell.radius === 0
        const dot: CSSProperties = {
          gridColumnStart: cell.x + 1,
          gridRowStart: cell.y + 1,
          opacity: still(pattern, cell),
        }
        if (!idle) {dot.animationDelay = `${-phase(pattern, cell) * duration[pattern]}ms`}
        return (
          <span
            key={`${cell.x}-${cell.y}`}
            {...stylexProps(styles.dot, !idle && styles[pattern])}
            style={dot}
          />
        )
      })}
    </span>
  )
}
