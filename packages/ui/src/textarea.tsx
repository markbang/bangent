import * as stylex from '@stylexjs/stylex'
import type { ChangeEventHandler, KeyboardEventHandler, Ref } from 'react'
import { focusRing, surface } from './styles'

export interface TextareaProps {
  'aria-label': string
  value: string
  onChange: ChangeEventHandler<HTMLTextAreaElement>
  onKeyDown?: KeyboardEventHandler<HTMLTextAreaElement>
  placeholder?: string
  rows?: number
  testId?: string
  ref?: Ref<HTMLTextAreaElement>
}

export function Textarea({ testId, rows = 1, ...props }: TextareaProps) {
  return <textarea rows={rows} data-testid={testId} {...props} {...stylex.props(surface.textarea, focusRing.ring)} />
}
