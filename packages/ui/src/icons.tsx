import { create, keyframes, props as stylexProps, when } from '@stylexjs/stylex'
import {
  ArrowLeft, ArrowUp, ArrowUpRight, Check, ChevronDown, Copy, Ellipsis, Folder,
  LoaderCircle, Mic, MicOff, Moon, PanelLeft, PanelRight, Paperclip, Pencil, Play, Plus,
  RotateCcw, Search, SlidersHorizontal, Square, Sun, Trash2, X, type LucideIcon,
} from 'lucide-react'
import type { ButtonHTMLAttributes, Ref } from 'react'
import type { IconName } from './icon-names'
import { focusRing, surface } from './styles'
import { border, color, size } from './tokens.stylex'

export { iconLabels, iconNames, type IconName } from './icon-names'

const icons = {
  plus: Plus,
  search: Search,
  'panel-left': PanelLeft,
  'panel-right': PanelRight,
  'arrow-left': ArrowLeft,
  pencil: Pencil,
  trash: Trash2,
  sun: Sun,
  moon: Moon,
  loader: LoaderCircle,
  check: Check,
  x: X,
  'chevron-down': ChevronDown,
  copy: Copy,
  'rotate-ccw': RotateCcw,
  play: Play,
  'arrow-up-right': ArrowUpRight,
  square: Square,
  paperclip: Paperclip,
  mic: Mic,
  'mic-off': MicOff,
  'arrow-up': ArrowUp,
  'more-horizontal': Ellipsis,
  sliders: SlidersHorizontal,
  folder: Folder,
} satisfies Record<IconName, LucideIcon>

export type IconSize = 16 | 20
export type IconTone = 'muted' | 'inherit' | 'danger'

const reducedMotion = '@media (prefers-reduced-motion: reduce)'

const spin = keyframes({
  from: { transform: 'rotate(0deg)' },
  to: { transform: 'rotate(360deg)' },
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
})

export interface IconProps {
  name: IconName
  size?: IconSize
  tone?: IconTone
}

export function Icon({ name, size: pixels = 16, tone = 'muted' }: IconProps) {
  const Glyph = icons[name]
  return (
    <Glyph
      aria-hidden="true"
      focusable="false"
      size={pixels}
      strokeWidth={1.5}
      {...stylexProps(
        styles.icon,
        pixels === 20 ? styles.large : styles.small,
        tone === 'muted' && styles.muted,
        tone === 'danger' && styles.danger,
      )}
    />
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

export function ThinkingIndicator({ label = 'Thinking' }: { label?: string }) {
  return <Spinner label={label} />
}
