import { create, props as stylexProps } from '@stylexjs/stylex'
import type {
  ChangeEventHandler,
  ClipboardEventHandler,
  FocusEventHandler,
  CompositionEventHandler,
  KeyboardEventHandler,
  ReactEventHandler,
  Ref,
} from 'react'
import { focusRing, surface } from './styles'
import { breakpoint, size, type } from './tokens.stylex'

export type TextareaProps = ({ readOnly: true; onChange?: never } | { readOnly?: false; onChange: ChangeEventHandler<HTMLTextAreaElement> }) & {
  'aria-label': string
  id?: string
  name?: string
  required?: boolean
  'aria-invalid'?: boolean
  'aria-describedby'?: string
  /** Grow to show a bounded text value without an internal scrollbar. */
  fit?: boolean
  value: string
  autoComplete?: 'off'
  onKeyDown?: KeyboardEventHandler<HTMLTextAreaElement>
  onSelect?: ReactEventHandler<HTMLTextAreaElement>
  onPaste?: ClipboardEventHandler<HTMLTextAreaElement>
  onFocus?: FocusEventHandler<HTMLTextAreaElement>
  onBlur?: FocusEventHandler<HTMLTextAreaElement>
  onCompositionStart?: CompositionEventHandler<HTMLTextAreaElement>
  onCompositionEnd?: CompositionEventHandler<HTMLTextAreaElement>
  /** The containing editor supplies the frame and focus ring. */
  embedded?: boolean
  /** Machine text, such as JSON: Geist Mono. */
  mono?: boolean
  placeholder?: string
  rows?: number
  disabled?: boolean
  /** The keyboard's return key on touch devices. */
  enterKeyHint?: 'enter' | 'done' | 'go' | 'next' | 'previous' | 'search' | 'send'
  testId?: string
  ref?: Ref<HTMLTextAreaElement>
  /** Makes the textarea the combobox of a listbox it controls; `activeId` is the highlighted option. */
  popup?: { id: string; open: boolean; activeId: string | undefined }
}

const styles = create({
  fit: {
    maxHeight: 'none',
    fontSize: { default: type.bodySize, [breakpoint.compact]: 'max(1rem, 1em)', [breakpoint.stack]: 'max(1rem, 1em)' },
  },
  inline: {
    minHeight: size.touchTarget,
    paddingInline: 0,
    paddingBlock: `max(0em, (${size.touchTarget} - 1lh) / 2)`,
  },
  stack: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)' },
  layer: { gridColumn: '1', gridRow: '1' },
  mirror: { visibility: 'hidden', whiteSpace: 'pre-wrap' },
  mono: {
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
  },
})

export function Textarea({ testId, rows = 1, popup, embedded = false, mono = false, fit = false, ...props }: TextareaProps) {
  const combobox = popup
    ? {
        role: 'combobox',
        'aria-multiline': true,
        'aria-autocomplete': 'list' as const,
        'aria-haspopup': 'listbox' as const,
        'aria-expanded': popup.open,
        'aria-controls': popup.open ? popup.id : undefined,
        'aria-activedescendant': popup.open ? popup.activeId : undefined,
      }
    : {}
  const mirror = fit && typeof CSS !== 'undefined' && !CSS.supports('field-sizing', 'content')
  const field = (
    <textarea
      rows={rows}
      data-testid={testId}
      {...combobox}
      {...props}
      {...stylexProps(surface.textarea, embedded ? [surface.embedded, fit ? styles.inline : surface.embeddedTextarea] : [surface.field, focusRing.ring], mono && styles.mono, popup?.open && surface.textareaRaised, fit && styles.fit, mirror && styles.layer)}
    />
  )
  if (!mirror) {return field}
  return <div {...stylexProps(styles.stack)}>
    {field}
    <span aria-hidden="true" {...stylexProps(surface.textarea, embedded ? [surface.embedded, styles.inline] : surface.field, styles.fit, styles.layer, styles.mirror)}>{props.value} </span>
  </div>
}
