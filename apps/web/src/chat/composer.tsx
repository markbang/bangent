import { Button, ComposerMenu, composerOptionId, FilePicker, focusRing, Icon, SendButton, Textarea } from '@bangent/ui'
import { border, breakpoint, color, radius, size, space, type } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import type { ModelRef } from '@bangent/sdk'
import {
  appendTranscript,
  type BuiltinCommand,
  builtinCommands,
  choiceItems,
  commandItems,
  createSendGuard,
  detectTrigger,
  insertReference,
  maxMentionFiles,
  mentionItems,
  modelItems,
  moveIndex,
  removeTrigger,
  type ComposerItem,
  type Trigger,
} from './composer-model'
import { finalTranscript, speechRecognition, type SpeechRecognitionLike } from './speech'
import { api } from '../api'

/** What Pi offers in this session: its models, the current model's thinking levels and its `/` commands. */
export type PiChoices = { models: readonly ModelRef[]; thinkingLevels: readonly string[]; commands: readonly string[] }

export interface ComposerProps {
  sessionId: string | undefined
  value: string
  onChange: (value: string) => void
  /** `followUp`: Alt+Enter while Pi answers, to wait until it is done instead of steering it. */
  onSend: (behavior?: 'followUp') => void
  onStop: () => void
  /** Pi is answering: Stop is offered, and a message sent now steers it. */
  running: boolean
  model: ModelRef | undefined
  thinkingLevel: string | undefined
  choices: PiChoices | undefined
  /** Asks Pi for its choices again, when a menu opens. */
  onLoadChoices: () => void
  onModelChange: (model: ModelRef) => void
  onThinkingChange: (level: string) => void
  onCommand: (command: BuiltinCommand) => void
  attachments: readonly File[]
  onAttach: (files: File[]) => void
  onRemoveAttachment: (index: number) => void
  /** Why the last send did not go out; shown above the input until the next attach or send. */
  error?: string
}

const styles = stylex.create({
  form: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.sm,
    minWidth: 0,
    margin: 0,
    padding: space.sm,
    paddingBlockStart: space.md,
    backgroundColor: color.paper,
    borderWidth: border.hairline,
    borderStyle: 'solid',
    borderColor: color.fieldEdge,
    borderRadius: radius.lg,
  },
  tools: {
    display: 'flex',
    alignItems: 'center',
    gap: { default: space.lg, [breakpoint.compact]: space.xs },
    minWidth: 0,
  },
  model: {
    minWidth: 0,
    marginInlineEnd: 'auto',
    paddingInline: space.sm,
  },
  modelLabel: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  actionLabel: {
    display: { default: 'inline', [breakpoint.compact]: 'none' },
  },
  attachments: {
    display: 'flex',
    flexWrap: 'wrap',
    columnGap: space.lg,
    minWidth: 0,
    maxHeight: '20dvh',
    overflowY: 'auto',
    margin: 0,
    padding: 0,
    listStyle: 'none',
  },
  chip: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space.xs,
    minWidth: 0,
    maxWidth: '100%',
  },
  chipName: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink2,
  },
  error: {
    margin: 0,
    minWidth: 0,
    overflowWrap: 'anywhere',
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.bad,
  },
  dot: {
    flexShrink: 0,
    width: size.dot,
    height: size.dot,
    borderRadius: radius.pill,
    backgroundColor: color.ember,
  },
})

type Menu = { kind: 'model' | 'thinking' } | { kind: 'trigger' }

const fileQueryDelayMs = 150

/** Files in the session's directory matching `query`; empty while closed and on any error. */
function useProjectFiles(sessionId: string | undefined, query: string | null): readonly string[] {
  const [files, setFiles] = useState<readonly string[]>([])
  useEffect(() => {
    if (query === null || sessionId === undefined) return
    const abort = new AbortController()
    const timer = setTimeout(() => {
      api.sessions
        .files(sessionId, query, { signal: abort.signal })
        .then((next) => setFiles(next.slice(0, maxMentionFiles)))
        .catch(() => {
          if (!abort.signal.aborted) setFiles([])
        })
    }, fileQueryDelayMs)
    return () => {
      clearTimeout(timer)
      abort.abort()
    }
  }, [sessionId, query])
  return files
}

function useDictation(append: (text: string) => void) {
  const [supported, setSupported] = useState(false)
  const [recording, setRecording] = useState(false)
  const recognition = useRef<SpeechRecognitionLike | null>(null)
  const appendRef = useRef(append)
  appendRef.current = append

  useEffect(() => {
    setSupported(speechRecognition() !== undefined)
    return () => recognition.current?.stop()
  }, [])

  const toggle = () => {
    if (recognition.current) {
      recognition.current.stop()
      return
    }
    const Recognition = speechRecognition()
    if (!Recognition) return
    const next = new Recognition()
    next.continuous = true
    next.interimResults = false
    next.lang = navigator.language
    next.onresult = (event) => appendRef.current(finalTranscript(event))
    next.onend = next.onerror = () => {
      if (recognition.current === next) recognition.current = null
      setRecording(false)
    }
    try {
      next.start()
      recognition.current = next
      setRecording(true)
    } catch (error) {
      console.error('Dictation could not start', error)
    }
  }

  return { supported, recording, toggle }
}

export function Composer({
  sessionId,
  value,
  onChange,
  onSend,
  onStop,
  running,
  model,
  thinkingLevel,
  choices,
  onLoadChoices,
  onModelChange,
  onThinkingChange,
  onCommand,
  attachments,
  onAttach,
  onRemoveAttachment,
  error,
}: ComposerProps) {
  const menuId = useId()
  const formRef = useRef<HTMLFormElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const [guard] = useState(createSendGuard)
  const pendingCaret = useRef<number | null>(null)
  const [caret, setCaret] = useState(0)
  const [picker, setPicker] = useState<'model' | 'thinking' | null>(null)
  const modelOpen = picker !== null
  const [dismissedAt, setDismissedAt] = useState<number | null>(null)
  const [active, setActive] = useState(0)
  const [focused, setFocused] = useState(false)
  const valueRef = useRef(value)
  valueRef.current = value

  const dictation = useDictation((text) => {
    const next = appendTranscript(valueRef.current, text)
    if (next === valueRef.current) return
    pendingCaret.current = next.length
    setCaret(next.length)
    onChange(next)
  })

  useLayoutEffect(() => {
    const input = inputRef.current
    if (input && pendingCaret.current !== null) {
      input.setSelectionRange(pendingCaret.current, pendingCaret.current)
      pendingCaret.current = null
    }
  }, [value])

  const trigger = modelOpen ? null : detectTrigger(value, caret)
  const menu: Menu | null = picker ? { kind: picker } : trigger && trigger.start !== dismissedAt ? { kind: 'trigger' } : null
  const files = useProjectFiles(sessionId, focused && menu?.kind === 'trigger' && trigger?.kind === 'mention' ? trigger.query : null)
  const commandsWanted = focused && trigger?.kind === 'command'
  useEffect(() => {
    if (commandsWanted) onLoadChoices()
  }, [commandsWanted])
  const items: ComposerItem[] =
    picker === 'model'
      ? modelItems(choices?.models ?? (model ? [model] : []), model)
      : picker === 'thinking'
        ? choiceItems('thinking', choices?.thinkingLevels ?? [], thinkingLevel)
        : trigger?.kind === 'mention'
          ? mentionItems(files, trigger.query)
          : trigger?.kind === 'command'
            ? commandItems(choices?.commands ?? [], trigger.query)
            : []
  const activeIndex = Math.min(active, Math.max(items.length - 1, 0))
  const open = focused && menu !== null
  const modelLabel = model ? model.id : 'No model'
  const thinkingShown = thinkingLevel !== undefined && (choices?.thinkingLevels.length ?? 0) > 1

  const focusInput = () => inputRef.current?.focus()

  const setDraft = (next: string, nextCaret: number) => {
    pendingCaret.current = nextCaret
    setCaret(nextCaret)
    onChange(next)
  }

  const close = () => {
    if (picker) setPicker(null)
    else if (trigger) setDismissedAt(trigger.start)
    focusInput()
  }

  const openPicker = (kind: 'model' | 'thinking') => {
    onLoadChoices()
    setActive(0)
    setPicker(kind)
    focusInput()
  }

  const runCommand = (command: BuiltinCommand, token: Trigger) => {
    const next = removeTrigger(value, token)
    setDraft(next.value, next.caret)
    if (command === 'model' || command === 'thinking') openPicker(command)
    else onCommand(command)
    focusInput()
  }

  const choose = (index: number) => {
    const item = items[index]
    if (!item) return
    if (picker === 'model') {
      const chosen = (choices?.models ?? []).find((entry) => `${entry.provider}/${entry.id}` === item.insert)
      if (chosen) onModelChange(chosen)
      setPicker(null)
      focusInput()
      return
    }
    if (picker === 'thinking') {
      onThinkingChange(item.insert)
      setPicker(null)
      focusInput()
      return
    }
    if (!trigger) return
    const name = item.insert.slice(1)
    if (trigger.kind === 'command' && item.id.startsWith('builtin:') && (builtinCommands as readonly string[]).includes(name)) {
      runCommand(name as BuiltinCommand, trigger)
      return
    }
    const next = insertReference(value, trigger, item.insert)
    setDraft(next.value, next.caret)
    focusInput()
  }

  const blank = value.trim() === '' && attachments.length === 0
  const submit = (behavior?: 'followUp') => {
    if (!blank) onSend(behavior)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const key = { key: event.key, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing, keyCode: event.keyCode }
    if (open && !guard.isComposing(key)) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        setActive(moveIndex(activeIndex, event.key === 'ArrowDown' ? 1 : -1, items.length))
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        close()
        return
      }
      if (((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') && items.length > 0) {
        event.preventDefault()
        choose(activeIndex)
        return
      }
    }
    if (!guard.shouldSend(key)) return
    event.preventDefault()
    submit(running && event.altKey ? 'followUp' : undefined)
  }

  return (
    <form
      ref={formRef}
      aria-label="Compose message"
      data-testid="composer"
      {...stylex.props(styles.form, focusRing.field)}
      onSubmit={(event: FormEvent) => {
        event.preventDefault()
        submit()
      }}
    >
      {error ? (
        <p data-testid="composer-error" role="alert" {...stylex.props(styles.error)}>
          {error}
        </p>
      ) : null}
      {attachments.length > 0 ? (
        <ul aria-label="Attachments" {...stylex.props(styles.attachments)}>
          {attachments.map((file, index) => (
            <li key={`${index}-${file.name}`} data-testid="attachment-chip" {...stylex.props(styles.chip)}>
              <span data-testid="attachment-name" title={file.name} {...stylex.props(styles.chipName)}>
                {file.name}
              </span>
              <Button
                variant="quiet"
                data-testid="attachment-remove"
                aria-label={`Remove ${file.name}`}
                onClick={() => {
                  onRemoveAttachment(index)
                  focusInput()
                }}
              >
                <Icon name="x" />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <Textarea
        embedded
        ref={inputRef}
        testId="composer-input"
        aria-label="Message"
        placeholder={dictation.recording ? 'Listening…' : 'Message'}
        rows={2}
        value={value}
        popup={{ id: menuId, open, activeId: items.length > 0 ? composerOptionId(menuId, activeIndex) : undefined }}
        onChange={(event) => {
          const next = event.target.value
          const nextCaret = event.target.selectionStart
          const nextTrigger = detectTrigger(next, nextCaret)
          if (!nextTrigger || nextTrigger.start !== dismissedAt) setDismissedAt(null)
          setPicker(null)
          setActive(0)
          setCaret(nextCaret)
          onChange(next)
        }}
        onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
        onPaste={(event) => {
          const pasted = Array.from(event.clipboardData.files)
          if (pasted.length === 0) return
          event.preventDefault()
          onAttach(pasted)
        }}
        onCompositionStart={guard.compositionStart}
        onCompositionEnd={guard.compositionEnd}
        onKeyDown={onKeyDown}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false)
          setPicker(null)
        }}
      />
      <div {...stylex.props(styles.tools)}>
        <Button
          variant="quiet"
          style={styles.model}
          data-testid="model-button"
          aria-label={`Choose model: ${modelLabel}`}
          title={model ? `${model.provider}/${model.id}` : modelLabel}
          aria-haspopup="listbox"
          aria-expanded={open && picker === 'model'}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => (picker === 'model' ? close() : openPicker('model'))}
        >
          <span {...stylex.props(styles.modelLabel)}>{modelLabel}</span>
          <Icon name="chevron-down" />
        </Button>
        {thinkingShown ? (
          <Button
            variant="quiet"
            data-testid="thinking-button"
            aria-label={`Thinking: ${thinkingLevel}`}
            aria-haspopup="listbox"
            aria-expanded={open && picker === 'thinking'}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => (picker === 'thinking' ? close() : openPicker('thinking'))}
          >
            {thinkingLevel}
          </Button>
        ) : null}
        <FilePicker label="Attach files" onFiles={onAttach} testIds={{ button: 'attach-button', input: 'attach-input' }}>
          <Icon name="paperclip" />
          <span {...stylex.props(styles.actionLabel)}>Attach</span>
        </FilePicker>
        {dictation.supported ? (
          <Button
            variant="quiet"
            data-testid="dictate-button"
            aria-label={dictation.recording ? 'Stop dictation' : 'Dictate'}
            title={dictation.recording ? 'Stop dictation' : 'Dictate'}
            aria-pressed={dictation.recording}
            onClick={dictation.toggle}
          >
            <Icon name={dictation.recording ? 'mic-off' : 'mic'} />
            <span {...stylex.props(styles.actionLabel)}>{dictation.recording ? 'Listening' : 'Dictate'}</span>
            {dictation.recording ? <span data-testid="dictate-dot" aria-hidden="true" {...stylex.props(styles.dot)} /> : null}
          </Button>
        ) : null}
        {running ? <SendButton mode="stop" data-testid="stop-button" onClick={onStop} /> : null}
        {!running || !blank ? <SendButton mode="send" data-testid="send-button" disabled={blank} /> : null}
      </div>
      <ComposerMenu
        id={menuId}
        label={picker === 'model' ? 'Models' : picker === 'thinking' ? 'Thinking' : trigger?.kind === 'command' ? 'Commands' : 'Files'}
        open={open}
        anchor={formRef}
        options={items}
        activeIndex={activeIndex}
        emptyText={picker === 'model' ? 'No models' : picker === 'thinking' ? 'No levels' : trigger?.kind === 'command' ? 'No commands' : 'No files'}
        onActiveChange={setActive}
        onSelect={choose}
        onClose={close}
      />
    </form>
  )
}
