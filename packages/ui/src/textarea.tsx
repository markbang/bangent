import * as stylex from '@stylexjs/stylex'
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

export interface TextareaProps {
  'aria-label': string
  value: string
  onChange: ChangeEventHandler<HTMLTextAreaElement>
  onKeyDown?: KeyboardEventHandler<HTMLTextAreaElement>
  onSelect?: ReactEventHandler<HTMLTextAreaElement>
  onPaste?: ClipboardEventHandler<HTMLTextAreaElement>
  onFocus?: FocusEventHandler<HTMLTextAreaElement>
  onBlur?: FocusEventHandler<HTMLTextAreaElement>
  onCompositionStart?: CompositionEventHandler<HTMLTextAreaElement>
  onCompositionEnd?: CompositionEventHandler<HTMLTextAreaElement>
  /** The containing editor supplies the frame and focus ring. */
  embedded?: boolean
  placeholder?: string
  rows?: number
  testId?: string
  ref?: Ref<HTMLTextAreaElement>
  /** Makes the textarea the combobox of a listbox it controls; `activeId` is the highlighted option. */
  popup?: { id: string; open: boolean; activeId: string | undefined }
}

export function Textarea({ testId, rows = 1, popup, embedded = false, ...props }: TextareaProps) {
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
  return (
    <textarea
      rows={rows}
      data-testid={testId}
      {...combobox}
      {...props}
      {...stylex.props(surface.textarea, embedded ? [surface.embedded, surface.embeddedTextarea] : [surface.field, focusRing.ring], popup?.open && surface.textareaRaised)}
    />
  )
}
