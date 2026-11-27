import { Button, Textarea } from '@bangent/ui'
import { space } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'
import type { FormEvent, KeyboardEvent } from 'react'

export interface ComposerProps {
  value: string
  onChange: (value: string) => void
  onSend: () => void
  onStop: () => void
  streaming: boolean
}

const styles = stylex.create({
  form: {
    display: 'flex',
    alignItems: 'flex-end',
    gap: space.md,
    minWidth: 0,
    margin: 0,
  },
  field: {
    flexGrow: 1,
    minWidth: 0,
  },
})

/** Enter sends; Shift+Enter and IME composition keep their native behaviour. */
const isSendKey = (event: KeyboardEvent<HTMLTextAreaElement>) =>
  event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229

export function Composer({ value, onChange, onSend, onStop, streaming }: ComposerProps) {
  const blank = value.trim() === ''
  const submit = () => {
    if (!streaming && !blank) onSend()
  }
  return (
    <form
      data-testid="composer"
      {...stylex.props(styles.form)}
      onSubmit={(event: FormEvent) => {
        event.preventDefault()
        submit()
      }}
    >
      <div {...stylex.props(styles.field)}>
        <Textarea
          testId="composer-input"
          aria-label="Message"
          placeholder="Message"
          rows={1}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (!isSendKey(event)) return
            event.preventDefault()
            submit()
          }}
        />
      </div>
      {streaming ? (
        <Button variant="line" data-testid="stop-button" onClick={onStop}>
          Stop
        </Button>
      ) : (
        <Button variant="fill" type="submit" data-testid="send-button" disabled={blank}>
          Send
        </Button>
      )}
    </form>
  )
}
