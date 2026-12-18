import { Button, Textarea, TextInput } from '@bangent/ui'
import { border, color, space, type } from '@bangent/ui/tokens.stylex'
import { ApiError } from '@bangent/sdk'
import type { TrustChoice, TrustQuestion, UiAnswer, UiDialog } from '@bangent/sdk'
import { api } from '../api'
import { warn } from '../warn'
import { useI18n } from '../i18n/locale'
import type { Translate } from '../i18n/translate'
import { create, props } from '@stylexjs/stylex'
import { useState } from 'react';
import type { KeyboardEvent } from 'react';

/** Something waiting on the user, inline above the composer: a dialog an extension opened, project trust, or a choice. */
export type Ask =
  | { kind: 'dialog'; dialog: UiDialog }
  | { kind: 'trust'; question: TrustQuestion }
  | { kind: 'pick'; id: string; question: string; options: ReadonlyArray<{ value: string; label: string }> }

export type AskAnswer =
  | { kind: 'dialog'; answer: UiAnswer }
  | { kind: 'trust'; choice: TrustChoice }
  | { kind: 'pick'; value: string | undefined }

export const askId = (ask: Ask) => (ask.kind === 'dialog' ? ask.dialog.id : ask.kind === 'trust' ? `trust:${ask.question.cwd}` : ask.id)

function cancelOf(ask: Ask): AskAnswer {
  switch (ask.kind) {
    case 'dialog':
      return { kind: 'dialog', answer: { cancelled: true } }
    case 'trust':
      return { kind: 'trust', choice: 'distrust' }
    case 'pick':
      return { kind: 'pick', value: undefined }
  }
}

const styles = create({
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

export async function answerDialog(session: string, id: string, answer: UiAnswer) {
  try {
    const result = await api.sessions.answer(session, id, answer)
    return result.ok === true ? 'session.answerReceived' as const : 'session.answerUnconfirmed' as const
  } catch (error) {
    if (error instanceof ApiError && error.status === 404 && error.code === 'dialog-not-found') {
      return 'session.answerClosed' as const
    }
    warn('Answering the dialog failed', error)
    return 'session.answerUnconfirmed' as const
  }
}

function DialogBody({ dialog, autoFocus, onAnswer }: { dialog: UiDialog; autoFocus: boolean; onAnswer: (answer: UiAnswer) => void }) {
  const { t } = useI18n()
  const [text, setText] = useState(dialog.method === 'editor' ? (dialog.prefill ?? '') : '')
  const cancel = () => onAnswer({ cancelled: true })
  switch (dialog.method) {
    case 'select':
      return <Options autoFocus={autoFocus} label={dialog.title} options={dialog.options.map((option) => ({ value: option, label: option }))} onPick={(value) => onAnswer({ value })} onCancel={cancel} />
    case 'confirm':
      return (
        <>
          {dialog.message ? <p data-testid="ask-detail" {...props(styles.detail)}>{dialog.message}</p> : null}
          <div {...props(styles.actions)}>
            <Button variant="quiet" data-testid="ask-yes" autoFocus={autoFocus} onClick={() => onAnswer({ confirmed: true })}>
              {t('ask.yes')}
            </Button>
            <Button variant="quiet" data-testid="ask-no" onClick={() => onAnswer({ confirmed: false })}>
              {t('ask.no')}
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
              autoFocus={autoFocus}
              value={text}
              {...(dialog.placeholder !== undefined && { placeholder: dialog.placeholder })}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {onAnswer({ value: text })}
              }}
            />
          ) : (
            <div {...props(styles.editor)}>
              <Textarea embedded aria-label={dialog.title} testId="ask-editor" rows={6} value={text} onChange={(event) => setText(event.target.value)} />
            </div>
          )}
          <div {...props(styles.actions)}>
            <Button variant="quiet" data-testid="ask-submit" onClick={() => onAnswer({ value: text })}>
              {t('ask.submit')}
            </Button>
            <Button variant="quiet" data-testid="ask-cancel" onClick={cancel}>
              {t('common.cancel')}
            </Button>
          </div>
        </>
      )
  }
}

function questionOf(ask: Ask, t: Translate): string {
  if (ask.kind === 'dialog') {return ask.dialog.title}
  if (ask.kind === 'trust') {return t('ask.trustFolder')}
  return ask.question
}

function Options({ label, options, onPick, onCancel, autoFocus = true }: { label: string; options: ReadonlyArray<{ value: string; label: string }>; onPick: (value: string) => void; onCancel: () => void; autoFocus?: boolean }) {
  const { t } = useI18n()
  return (
    <>
      <div role="group" aria-label={label} {...props(styles.options)}>
        {options.map((option, index) => (
          <Button key={`${index}-${option.value}`} block variant="quiet" data-testid="ask-option" autoFocus={autoFocus && index === 0} onClick={() => onPick(option.value)}>
            {option.label}
          </Button>
        ))}
      </div>
      <div {...props(styles.actions)}>
        <Button variant="quiet" data-testid="ask-cancel" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </>
  )
}

/** Escape cancels an inline ask. In a dialog it only dismisses the preview. */
export function AskStack({ asks, onAnswer, inDialog = false, autoFocus = !inDialog }: { asks: ReadonlyArray<Ask>; onAnswer: (ask: Ask, answer: AskAnswer) => void; inDialog?: boolean; autoFocus?: boolean }) {
  const { t } = useI18n()
  const ask = asks[0]
  if (!ask) {return null}
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (inDialog || event.key !== 'Escape' || ask.kind === 'trust') {return}
    event.preventDefault()
    onAnswer(ask, cancelOf(ask))
  }
  return (
    <div data-testid="ask" data-kind={ask.kind} aria-live="polite" onKeyDown={onKeyDown} {...props(styles.stack)}>
      <div {...props(styles.head)}>
        <p data-testid="ask-question" {...props(styles.question)}>
          {questionOf(ask, t)}
        </p>
        {asks.length > 1 ? (
          <span data-testid="ask-position" {...props(styles.position)}>
            {t('ask.position', { index: 1, total: asks.length })}
          </span>
        ) : null}
      </div>
      {ask.kind === 'dialog' ? (
        <DialogBody key={ask.dialog.id} autoFocus={autoFocus} dialog={ask.dialog} onAnswer={(answer) => onAnswer(ask, { kind: 'dialog', answer })} />
      ) : ask.kind === 'pick' ? (
        <Options autoFocus={autoFocus} label={ask.question} options={ask.options} onPick={(value) => onAnswer(ask, { kind: 'pick', value })} onCancel={() => onAnswer(ask, cancelOf(ask))} />
      ) : (
        <>
          <p data-testid="ask-detail" {...props(styles.detail)}>{ask.question.cwd}</p>
          <div {...props(styles.actions)}>
            <Button variant="quiet" data-testid="trust-folder" autoFocus={autoFocus} onClick={() => onAnswer(ask, { kind: 'trust', choice: 'trust' })}>
              {t('ask.trust')}
            </Button>
            {ask.question.parent ? (
              <Button variant="quiet" data-testid="trust-parent" title={ask.question.parent} onClick={() => onAnswer(ask, { kind: 'trust', choice: 'trust-parent' })}>
                {t('ask.trustParent')}
              </Button>
            ) : null}
            <Button variant="quiet" data-testid="trust-no" onClick={() => onAnswer(ask, { kind: 'trust', choice: 'distrust' })}>
              {t('ask.doNotTrust')}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
