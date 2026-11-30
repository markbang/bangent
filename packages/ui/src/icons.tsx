import { create, keyframes, props as stylexProps, when } from '@stylexjs/stylex'
import type { ButtonHTMLAttributes, Ref } from 'react'
import { focusRing, surface } from './styles'
import type { IconName } from './icon-names';
import { border, color, size } from './tokens.stylex'

export { iconLabels, iconNames, type IconName } from './icon-names'

const circle = (cx: number, cy: number, r: number) => `M${cx + r} ${cy}a${r} ${r} 0 1 1-${2 * r} 0a${r} ${r} 0 1 1 ${2 * r} 0z`

const rect = (x: number, y: number, w: number, h: number, r: number) =>
  `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1-${r} ${r}h-${w - 2 * r}a${r} ${r} 0 0 1-${r}-${r}v-${h - 2 * r}a${r} ${r} 0 0 1 ${r}-${r}z`

/** Stroke paths on a 24 grid with a 2-unit margin. */
const paths: Record<IconName, ReadonlyArray<string>> = {
  plus: ['M12 5v14', 'M5 12h14'],
  search: [circle(11, 11, 7), 'M16 16l4 4'],
  'panel-left': [rect(3, 4, 18, 16, 2), 'M9 4v16'],
  'panel-right': [rect(3, 4, 18, 16, 2), 'M15 4v16'],
  'arrow-left': ['M19 12H5', 'M11 6l-6 6 6 6'],
  pencil: ['M16 4l4 4L9 19l-5 1 1-5L16 4z', 'M13.5 6.5l4 4'],
  trash: ['M4 7h16', 'M9 7V4h6v3', 'M6 7l1 13h10l1-13', 'M10 11v5', 'M14 11v5'],
  sun: [
    circle(12, 12, 4),
    'M12 2v2',
    'M12 20v2',
    'M2 12h2',
    'M20 12h2',
    'M4.93 4.93l1.41 1.41',
    'M17.66 17.66l1.41 1.41',
    'M4.93 19.07l1.41-1.41',
    'M17.66 6.34l1.41-1.41',
  ],
  moon: ['M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z'],
  loader: ['M12 3a9 9 0 1 0 9 9'],
  check: ['M5 12.5l4.5 4.5L19 7'],
  x: ['M6 6l12 12', 'M18 6L6 18'],
  'chevron-down': ['M6 9l6 6 6-6'],
  copy: [rect(9, 9, 11, 11, 2), 'M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3'],
  'rotate-ccw': ['M4 12a8 8 0 1 0 2.34-5.66L4 8.5', 'M4 4v4.5h4.5'],
  play: ['M7 5v14l12-7L7 5z'],
  'arrow-up-right': ['M7 17L17 7', 'M8 7h9v9'],
  square: [rect(5, 5, 14, 14, 2)],
  paperclip: ['M20 11.5l-8.1 8.1a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8'],
  mic: [rect(9, 3, 6, 11, 3), 'M5 11a7 7 0 0 0 14 0', 'M12 18v3'],
  'mic-off': [
    'M3 3l18 18',
    'M15 10V6a3 3 0 0 0-5.7-1.3',
    'M9 9v2a3 3 0 0 0 5.1 2.1',
    'M19 11a7 7 0 0 1-1.2 3.9',
    'M5 11a7 7 0 0 0 11.5 5.4',
    'M12 18v3',
  ],
  'arrow-up': ['M12 19V5', 'M6 11l6-6 6 6'],
  'more-horizontal': [circle(5, 12, 1), circle(12, 12, 1), circle(19, 12, 1)],
  sliders: ['M4 7h10', 'M18 7h2', circle(16, 7, 2), 'M4 17h2', 'M10 17h10', circle(8, 17, 2)],
  folder: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z'],
}

export type IconSize = 16 | 20
export type IconTone = 'muted' | 'inherit' | 'danger'

const reducedMotion = '@media (prefers-reduced-motion: reduce)'

const spin = keyframes({
  from: { transform: 'rotate(0deg)' },
  to: { transform: 'rotate(360deg)' },
})

const pixelWave = keyframes({
  '0%': { opacity: 0.2 },
  '22%': { opacity: 1 },
  '42%': { opacity: 1 },
  '68%': { opacity: 0.2 },
  '100%': { opacity: 0.2 },
})

const styles = create({
  icon: {
    display: 'block',
    flexShrink: 0,
    transform: `translateY(${border.hairline})`,
  },
  small: { width: size.icon, height: size.icon },
  large: { width: size.iconLarge, height: size.iconLarge },
  muted: {
    color: {
      default: color.ink3,
      [when.ancestor(':hover')]: color.ink,
      [when.ancestor(':focus-visible')]: color.ink,
    },
  },
  danger: { color: color.bad },
  buttonActive: {
    color: color.iris,
    backgroundColor: color.irisWash,
  },
  buttonDanger: {
    color: { default: color.bad, ':hover': color.bad, ':focus-visible': color.bad },
  },
  disabled: {
    cursor: 'default',
    opacity: 0.5,
  },
  spinner: {
    display: 'inline-flex',
    flexShrink: 0,
    animationName: { default: spin, [reducedMotion]: 'none' },
    animationDuration: '800ms',
    animationTimingFunction: 'linear',
    animationIterationCount: 'infinite',
  },
  pixelGrid: {
    display: 'block',
    flexShrink: 0,
    width: size.icon,
    height: size.icon,
  },
  pixel: {
    opacity: { default: 0.2, [reducedMotion]: 0.75 },
    animationName: { default: pixelWave, [reducedMotion]: 'none' },
    animationDuration: '720ms',
    animationTimingFunction: 'ease-in-out',
    animationIterationCount: 'infinite',
  },
  delay0: { animationDelay: '0ms' },
  delay1: { animationDelay: '90ms' },
  delay2: { animationDelay: '180ms' },
  delay3: { animationDelay: '270ms' },
  delay4: { animationDelay: '360ms' },
})

export interface IconProps {
  name: IconName
  size?: IconSize
  tone?: IconTone
}

export function Icon({ name, size: pixels = 16, tone = 'muted' }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...stylexProps(
        styles.icon,
        pixels === 20 ? styles.large : styles.small,
        tone === 'muted' && styles.muted,
        tone === 'danger' && styles.danger,
      )}
    >
      {paths[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  )
}

export interface IconButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'style' | 'children' | 'aria-label' | 'type'> {
  label: string
  name: IconName
  size?: IconSize
  tone?: Exclude<IconTone, 'inherit'>
  /** Pressed or current: ink instead of ink-3. */
  active?: boolean
  ref?: Ref<HTMLButtonElement>
  'data-testid'?: string
}

/** A square action that is only an icon; the label is its accessible name. */
export function IconButton({ label, name, size: pixels = 16, tone = 'muted', active = false, ...props }: IconButtonProps) {
  return (
    <button
      type="button"
      {...props}
      aria-label={label}
      title={props.title ?? label}
      data-icon-only=""
      {...stylexProps(surface.iconButton, active && styles.buttonActive, tone === 'danger' && styles.buttonDanger, props.disabled && styles.disabled, focusRing.ring)}
    >
      <Icon name={name} size={pixels} tone="inherit" />
    </button>
  )
}

export function Spinner({ label = 'Running' }: { label?: string }) {
  return (
    <span role="img" aria-label={label} {...stylexProps(styles.spinner)}>
      <Icon name="loader" tone="inherit" />
    </span>
  )
}

const pixelCells = [
  { x: 3, y: 3, d: 0 },
  { x: 10, y: 3, d: 1 },
  { x: 17, y: 3, d: 2 },
  { x: 3, y: 10, d: 1 },
  { x: 10, y: 10, d: 2 },
  { x: 17, y: 10, d: 3 },
  { x: 3, y: 17, d: 2 },
  { x: 10, y: 17, d: 3 },
  { x: 17, y: 17, d: 4 },
] as const

const pixelDelays = [styles.delay0, styles.delay1, styles.delay2, styles.delay3, styles.delay4] as const

export function ThinkingIndicator({ label = 'Thinking' }: { label?: string }) {
  return (
    <svg
      role="img"
      aria-label={label}
      focusable="false"
      viewBox="0 0 24 24"
      fill="currentColor"
      {...stylexProps(styles.pixelGrid)}
    >
      {pixelCells.map(({ x, y, d }) => (
        <rect key={`${x}-${y}`} x={x} y={y} width={4} height={4} rx={1} {...stylexProps(styles.pixel, pixelDelays[d])} />
      ))}
    </svg>
  )
}
