import { Button, Textarea, TextInput } from '@bangent/ui'
import { border, color, space, type } from '@bangent/ui/tokens.stylex'
import type { TrustChoice, TrustQuestion, UiAnswer, UiDialog } from '@bangent/sdk'
import * as stylex from '@stylexjs/stylex'
import { useState, type KeyboardEvent } from 'react'

/** Something waiting on the user, inline above the composer: a dialog an extension opened, project trust, or a confirmation. */
export type Ask =
  | { kind: 'dialog'; dialog: UiDialog }
  | { kind: 'trust'; question: TrustQuestion }
  | { kind: 'confirm'; id: string; question: string; detail: string; confirm: string }
  | { kind: 'pick'; id: string; question: string; options: readonly { value: string; label: string }[] }

export type AskAnswer =
  | { kind: 'dialog'; answer: UiAnswer }
  | { kind: 'trust'; choice: TrustChoice }
  | { kind: 'confirm'; confirmed: boolean }
  | { kind: 'pick'; value: string | undefined }

export const askId = (ask: Ask) => (ask.kind === 'dialog' ? ask.dialog.id : ask.kind === 'trust' ? `trust:${ask.question.cwd}` : ask.id)

function cancelOf(ask: Ask): AskAnswer {
  switch (ask.kind) {
    case 'dialog':
      return { kind: 'dialog', answer: { cancelled: true } }
    case 'trust':
      return { kind: 'trust', choice: 'distrust' }
    case 'confirm':
      return { kind: 'confirm', confirmed: false }
    case 'pick':
      return { kind: 'pick', value: undefined }
  }
}

const styles = stylex.create({
  stack: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.sm,
    minWidth: 0,
    paddingBlock: space.md,
    borderTopWidth: border.hairline,
    borderTopStyle: 'solid',
    borderTopColor: color.hairline,
    borderBottomWidth: border.hairline,
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
  },
  head: { display: 'flex', alignItems: 'baseline', gap: space.md, minWidth: 0 },
  question: { flexGrow: 1, minWidth: 0, margin: 0, fontSize: type.bodySize, lineHeight: type.bodyLineHeight, color: color.ink, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
  position: { flexShrink: 0, fontFamily: type.monoFont, fontSize: type.monoSize, lineHeight: type.monoLineHeight, color: color.ink3 },
  detail: {
    margin: 0,
    minWidth: 0,
    maxHeight: '40dvh',
    overflowY: 'auto',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
    color: color.ink,
  },
  actions: { display: 'flex', flexWrap: 'wrap', gap: space.sm },
  options: { display: 'flex', flexDirection: 'column', minWidth: 0 },
  editor: {
    minWidth: 0,
    paddingBlock: space.sm,
    paddingInline: space.md,
    borderWidth: border.hairline,
    borderStyle: 'solid',
    borderColor: color.fieldEdge,
    borderRadius: space.xs,
  },
})

function DialogBody({ dialog, onAnswer }: { dialog: UiDialog; onAnswer: (answer: UiAnswer) => void }) {
  const [text, setText] = useState(dialog.method === 'editor' ? (dialog.prefill ?? '') : '')
  const cancel = () => onAnswer({ cancelled: true })
  switch (dialog.method) {
    case 'select':
      return <Options label={dialog.title} options={dialog.options.map((option) => ({ value: option, label: option }))} onPick={(value) => onAnswer({ value })} onCancel={cancel} />
    case 'confirm':
      return (
        <>
          {dialog.message ? <p data-testid="ask-detail" {...stylex.props(styles.detail)}>{dialog.message}</p> : null}
          <div {...stylex.props(styles.actions)}>
            <Button variant="quiet" data-testid="ask-yes" autoFocus onClick={() => onAnswer({ confirmed: true })}>
              Yes
            </Button>
            <Button variant="quiet" data-testid="ask-no" onClick={() => onAnswer({ confirmed: false })}>
              No
            </Button>
          </div>
        </>
      )
    case 'input':
    case 'editor':
      return (
        <>
          {dialog.method === 'input' ? (
            <TextInput
              label={dialog.title}
              hideLabel
              testId="ask-input"
              autoFocus
              value={text}
              {...(dialog.placeholder !== undefined && { placeholder: dialog.placeholder })}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) onAnswer({ value: text })
              }}
            />
          ) : (
            <div {...stylex.props(styles.editor)}>
              <Textarea embedded aria-label={dialog.title} testId="ask-editor" rows={6} value={text} onChange={(event) => setText(event.target.value)} />
            </div>
          )}
          <div {...stylex.props(styles.actions)}>
            <Button variant="quiet" data-testid="ask-submit" onClick={() => onAnswer({ value: text })}>
              Submit
            </Button>
            <Button variant="quiet" data-testid="ask-cancel" onClick={cancel}>
              Cancel
            </Button>
          </div>
        </>
      )
  }
}

function questionOf(ask: Ask): string {
  if (ask.kind === 'dialog') return ask.dialog.title
  if (ask.kind === 'trust') return 'Trust this folder?'
  return ask.question
}

function Options({ label, options, onPick, onCancel }: { label: string; options: readonly { value: string; label: string }[]; onPick: (value: string) => void; onCancel: () => void }) {
  return (
    <>
      <div role="group" aria-label={label} {...stylex.props(styles.options)}>
        {options.map((option, index) => (
          <Button key={`${index}-${option.value}`} block variant="quiet" data-testid="ask-option" autoFocus={index === 0} onClick={() => onPick(option.value)}>
            {option.label}
          </Button>
        ))}
      </div>
      <div {...stylex.props(styles.actions)}>
        <Button variant="quiet" data-testid="ask-cancel" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </>
  )
}

/** The oldest open ask, one at a time; Escape cancels it. */
export function AskStack({ asks, onAnswer }: { asks: readonly Ask[]; onAnswer: (ask: Ask, answer: AskAnswer) => void }) {
  const ask = asks[0]
  if (!ask) return null
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape' || ask.kind === 'trust') return
    event.preventDefault()
    onAnswer(ask, cancelOf(ask))
  }
  return (
    <div data-testid="ask" data-kind={ask.kind} aria-live="polite" onKeyDown={onKeyDown} {...stylex.props(styles.stack)}>
      <div {...stylex.props(styles.head)}>
        <p data-testid="ask-question" {...stylex.props(styles.question)}>
          {questionOf(ask)}
        </p>
        {asks.length > 1 ? (
          <span data-testid="ask-position" {...stylex.props(styles.position)}>
            1/{asks.length}
          </span>
        ) : null}
      </div>
      {ask.kind === 'dialog' ? (
        <DialogBody key={ask.dialog.id} dialog={ask.dialog} onAnswer={(answer) => onAnswer(ask, { kind: 'dialog', answer })} />
      ) : ask.kind === 'pick' ? (
        <Options label={ask.question} options={ask.options} onPick={(value) => onAnswer(ask, { kind: 'pick', value })} onCancel={() => onAnswer(ask, cancelOf(ask))} />
      ) : ask.kind === 'trust' ? (
        <>
          <p data-testid="ask-detail" {...stylex.props(styles.detail)}>{ask.question.cwd}</p>
          <div {...stylex.props(styles.actions)}>
            <Button variant="quiet" data-testid="trust-folder" autoFocus onClick={() => onAnswer(ask, { kind: 'trust', choice: 'trust' })}>
              Trust
            </Button>
            {ask.question.parent ? (
              <Button variant="quiet" data-testid="trust-parent" title={ask.question.parent} onClick={() => onAnswer(ask, { kind: 'trust', choice: 'trust-parent' })}>
                Trust parent folder
              </Button>
            ) : null}
            <Button variant="quiet" data-testid="trust-no" onClick={() => onAnswer(ask, { kind: 'trust', choice: 'distrust' })}>
              Do not trust
            </Button>
          </div>
        </>
      ) : (
        <>
          <p data-testid="ask-detail" {...stylex.props(styles.detail)}>{ask.detail}</p>
          <div {...stylex.props(styles.actions)}>
            <Button variant="quiet" data-testid="ask-yes" autoFocus onClick={() => onAnswer(ask, { kind: 'confirm', confirmed: true })}>
              {ask.confirm}
            </Button>
            <Button variant="quiet" data-testid="ask-no" onClick={() => onAnswer(ask, { kind: 'confirm', confirmed: false })}>
              Cancel
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
