import { Button, ComposerMenu, composerOptionId, FilePicker, Icon, SearchPicker, SendButton, Textarea } from '@bangent/ui'
import { border, breakpoint, color, focus, pointer, radius, size, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { modelKey } from '@bangent/sdk';
import type { CatalogModel, ModelRef } from '@bangent/sdk';
import { appendTranscript, builtinCommands, choiceItems, commandItems, createSendGuard, detectTrigger, insertReference, maxMentionFiles, mentionItems, moveIndex, removeTrigger } from './composer-model';
import type { BuiltinCommand, ComposerItem, Trigger } from './composer-model';
import { useModelCatalog } from './model-catalog'
import { finalTranscript, speechRecognition } from './speech';
import type { SpeechRecognitionLike } from './speech';
import { api } from '../api'

/** What Pi offers in this session: its models, the current model's thinking levels and its `/` commands. */
export type PiChoices = { models: ReadonlyArray<CatalogModel>; thinkingLevels: ReadonlyArray<string>; commands: ReadonlyArray<string> }

export interface ComposerProps {
  sessionId: string | undefined
  value: string
  onChange: (value: string) => void
  /** `followUp`: Alt+Enter while Pi answers, to wait until it is done instead of steering it. */
  onSend: (behavior?: 'followUp') => void
  sendDisabled?: boolean
  focusOnCreate?: boolean
  onStop: () => void
  /** Pi is answering: Stop is offered, and a message sent now steers it. */
  running: boolean
  model: ModelRef | undefined
  thinkingLevel: string | undefined
  /** Undefined until Pi has answered, null when asking it failed. */
  choices: PiChoices | null | undefined
  /** Asks Pi for its choices again, when a menu opens. */
  onLoadChoices: () => void
  onModelChange: (model: ModelRef) => void
  onThinkingChange: (level: string) => void
  onCommand: (command: BuiltinCommand) => void
  attachments: ReadonlyArray<File>
  onAttach: (files: Array<File>) => void
  onRemoveAttachment: (index: number) => void
  /** Why the last send did not go out; shown above the input until the next attach or send. */
  error?: string
}

const narrowWritingLine = '@container (max-width: 20em)'

const styles = create({
  form: {
    containerType: 'inline-size',
    display: 'flex',
    flexDirection: 'column',
    gap: 0,
    minWidth: 0,
    margin: 0,
    padding: space.xs,
    backgroundColor: color.surface,
    borderWidth: border.hairline,
    borderStyle: 'solid',
    borderColor: color.fieldEdge,
    borderRadius: radius.lg,
    WebkitTapHighlightColor: 'transparent',
    outlineOffset: `calc(-1 * ${focus.width})`,
    outlineColor: color.ink2,
    outlineWidth: focus.width,
    outlineStyle: { default: 'none', ':has(textarea:focus-visible)': 'solid' },
  },
  inline: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
  },
  writing: {
    display: 'flex',
    alignItems: 'center',
    minWidth: 0,
    paddingInline: space.sm,
    paddingBlockStart: space.sm,
  },
  inlineWriting: {
    flexGrow: 1,
    flexBasis: { default: 0, [narrowWritingLine]: '100%' },
    paddingBlockStart: 0,
    paddingInlineEnd: 0,
  },
  tools: {
    display: 'flex',
    alignItems: 'center',
    minWidth: 0,
  },
  inlineTools: {
    maxWidth: { default: `calc(100% - max(7ch, ${size.touchTarget}))`, [narrowWritingLine]: '100%' },
    flexGrow: { default: 0, [narrowWritingLine]: 1 },
  },
  context: {
    display: 'flex',
    alignItems: 'center',
    minWidth: 0,
    marginInlineEnd: 'auto',
  },
  model: {
    minWidth: { default: 0, [breakpoint.compact]: size.touchTarget, [breakpoint.stack]: size.touchTarget, [pointer.coarse]: size.touchTarget },
    paddingInline: space.xs,
    color: color.ink2,
    backgroundColor: { default: 'transparent', ':enabled:hover': { default: 'transparent', '@media (hover: hover)': color.surface2 }, ':enabled:active': color.surfacePressed },
  },
  caret: { display: 'inline-flex' },
  caretOpen: { transform: 'rotate(180deg)' },
  modelLabel: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  voice: {
    position: 'relative',
    flexShrink: 0,
    width: { default: size.control, [breakpoint.compact]: size.touchTarget, [breakpoint.stack]: size.touchTarget, [pointer.coarse]: size.touchTarget },
    paddingInline: 0,
  },
  attachments: {
    display: 'flex',
    flexWrap: 'wrap',
    columnGap: space.lg,
    minWidth: 0,
    maxHeight: '20dvh',
    overflowY: 'auto',
    margin: 0,
    paddingBlockStart: space.sm,
    paddingInline: space.md,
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
    paddingBlockStart: space.sm,
    paddingInline: space.md,
    margin: 0,
    minWidth: 0,
    overflowWrap: 'anywhere',
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.bad,
  },
  dot: {
    position: 'absolute',
    insetInlineEnd: space.xs,
    insetBlockStart: space.xs,
    width: size.dot,
    height: size.dot,
    borderRadius: radius.pill,
    backgroundColor: color.ember,
  },
})

const fileQueryDelayMs = 150

/** Files in the session's directory matching `query`; empty while closed and on any error. */
function useProjectFiles(sessionId: string | undefined, query: string | null): ReadonlyArray<string> {
  const [files, setFiles] = useState<ReadonlyArray<string>>([])
  useEffect(() => {
    if (query === null || sessionId === undefined) {return}
    const abort = new AbortController()
    const timer = setTimeout(() => {
      api.sessions
        .files(sessionId, query, { signal: abort.signal })
        .then((next) => setFiles(next.slice(0, maxMentionFiles)))
        .catch(() => {
          if (!abort.signal.aborted) {setFiles([])}
        })
    }, fileQueryDelayMs)
    return () => {
      clearTimeout(timer)
      abort.abort()
    }
  }, [sessionId, query])
  return files
}

const subscribeToSupport = () => () => {}
const supportsSpeech = () => speechRecognition() !== undefined
const serverSpeechSupport = () => false

function useDictation(append: (text: string) => void) {
  const supported = useSyncExternalStore(subscribeToSupport, supportsSpeech, serverSpeechSupport)
  const [recording, setRecording] = useState(false)
  const recognition = useRef<SpeechRecognitionLike | null>(null)
  const appendRef = useRef(append)
  useLayoutEffect(() => { appendRef.current = append }, [append])

  useEffect(() => () => recognition.current?.stop(), [])

  const toggle = () => {
    if (recognition.current) {
      recognition.current.stop()
      return
    }
    const Recognition = speechRecognition()
    if (!Recognition) {return}
    const next = new Recognition()
    next.continuous = true
    next.interimResults = false
    next.lang = navigator.language
    next.onresult = (event) => appendRef.current(finalTranscript(event))
    next.onend = next.onerror = () => {
      if (recognition.current === next) {recognition.current = null}
      setRecording(false)
    }
    try {
      next.start()
      recognition.current = next
      setRecording(true)
    } catch (error) {
      // oxlint-disable-next-line no-console -- Report the failure without dispatching a global error event.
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
  sendDisabled,
  focusOnCreate,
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
  useEffect(() => { if (focusOnCreate) {inputRef.current?.focus()} }, [focusOnCreate])
  const [guard] = useState(createSendGuard)
  const pendingCaret = useRef<number | null>(null)
  const [caret, setCaret] = useState(0)
  const [modelOpen, setModelOpen] = useState(false)
  const [thinkingOpen, setThinkingOpen] = useState(false)
  const [dismissedAt, setDismissedAt] = useState<number | null>(null)
  const [active, setActive] = useState(0)
  const [focused, setFocused] = useState(false)

  const dictation = useDictation((text) => {
    const next = appendTranscript(value, text)
    if (next === value) {return}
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

  const catalog = useModelCatalog(choices === null ? null : choices?.models, model)
  const trigger = modelOpen || thinkingOpen ? null : detectTrigger(value, caret)
  const open = focused && (thinkingOpen || (trigger !== null && trigger.start !== dismissedAt))
  const files = useProjectFiles(sessionId, open && trigger?.kind === 'mention' ? trigger.query : null)
  const commandsWanted = focused && trigger?.kind === 'command'
  const loadCommandChoices = useEffectEvent(onLoadChoices)
  useEffect(() => {
    if (commandsWanted) {loadCommandChoices()}
  }, [commandsWanted])
  const items: Array<ComposerItem> = thinkingOpen
    ? choiceItems('thinking', choices?.thinkingLevels ?? [], thinkingLevel)
    : trigger?.kind === 'mention'
      ? mentionItems(files, trigger.query)
      : trigger?.kind === 'command' ? commandItems(choices?.commands ?? [], trigger.query) : []
  const activeIndex = Math.min(active, Math.max(items.length - 1, 0))
  const thinkingShown = thinkingLevel !== undefined && (choices?.thinkingLevels.length ?? 0) > 1

  const focusInput = () => inputRef.current?.focus()

  const setDraft = (next: string, nextCaret: number) => {
    pendingCaret.current = nextCaret
    setCaret(nextCaret)
    onChange(next)
  }

  const close = () => {
    if (thinkingOpen) {setThinkingOpen(false)}
    else if (trigger) {setDismissedAt(trigger.start)}
    focusInput()
  }

  const showModels = (next: boolean) => {
    if (next) {onLoadChoices()}
    setModelOpen(next)
  }

  const showThinking = () => {
    onLoadChoices()
    setActive(0)
    setThinkingOpen(true)
    focusInput()
  }

  const runCommand = (command: BuiltinCommand, token: Trigger) => {
    const next = removeTrigger(value, token)
    setDraft(next.value, next.caret)
    if (command === 'model') {return showModels(true)}
    if (command === 'thinking') {return showThinking()}
    onCommand(command)
    focusInput()
  }

  const choose = (index: number) => {
    const item = items[index]
    if (!item) {return}
    if (thinkingOpen) {
      onThinkingChange(item.insert)
      setThinkingOpen(false)
      focusInput()
      return
    }
    if (!trigger) {return}
    const command = builtinCommands.find((name) => item.id === `builtin:${name}`)
    if (trigger.kind === 'command' && command) {
      runCommand(command, trigger)
      return
    }
    const next = insertReference(value, trigger, item.insert)
    setDraft(next.value, next.caret)
    focusInput()
  }

  const blank = value.trim() === '' && attachments.length === 0
  const inline = value === '' && attachments.length === 0 && !error && !running && !dictation.recording
  const messageLabel = 'Message'
  const voiceLabel = dictation.recording ? 'Stop dictation' : 'Dictate'
  const thinkingLabel = `Thinking: ${thinkingLevel}`
  const submit = (behavior?: 'followUp') => {
    if (!blank && !sendDisabled) {onSend(behavior)}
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
    if (!guard.shouldSend(key)) {return}
    event.preventDefault()
    submit(running && event.altKey ? 'followUp' : undefined)
  }

  return (
    <form
      ref={formRef}
      aria-label="Compose message"
      lang={catalog.lang}
      data-testid="composer"
      {...props(styles.form, inline && styles.inline)}
      onSubmit={(event: FormEvent) => {
        event.preventDefault()
        submit()
      }}
    >
      {error ? (
        <p data-testid="composer-error" role="alert" {...props(styles.error)}>
          {error}
        </p>
      ) : null}
      {attachments.length > 0 ? (
        <ul aria-label="Attachments" {...props(styles.attachments)}>
          {attachments.map((file, index) => (
            <li key={`${index}-${file.name}`} data-testid="attachment-chip" {...props(styles.chip)}>
              <span data-testid="attachment-name" title={file.name} {...props(styles.chipName)}>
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
      <div {...props(styles.writing, inline && styles.inlineWriting)}>
        <Textarea
          embedded
          ref={inputRef}
          testId="composer-input"
          aria-label={messageLabel}
          placeholder={dictation.recording ? 'Listening…' : messageLabel}
          rows={1}
          value={value}
          popup={{ id: menuId, open, activeId: items.length > 0 ? composerOptionId(menuId, activeIndex) : undefined }}
          onChange={(event) => {
            const next = event.target.value
            const nextCaret = event.target.selectionStart
            const nextTrigger = detectTrigger(next, nextCaret)
            if (!nextTrigger || nextTrigger.start !== dismissedAt) {setDismissedAt(null)}
            setThinkingOpen(false)
            setActive(0)
            setCaret(nextCaret)
            onChange(next)
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          onPaste={(event) => {
            const pasted = Array.from(event.clipboardData.files)
            if (pasted.length === 0) {return}
            event.preventDefault()
            onAttach(pasted)
          }}
          onCompositionStart={guard.compositionStart}
          onCompositionEnd={guard.compositionEnd}
          onKeyDown={onKeyDown}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false)
            setThinkingOpen(false)
          }}
        />
      </div>
      <div {...props(styles.tools, inline && styles.inlineTools)}>
        <div {...props(styles.context)}>
          <FilePicker label="Attach files" onFiles={onAttach} testIds={{ button: 'attach-button', input: 'attach-input' }} />
          <SearchPicker
            align={inline ? 'end' : 'start'}
            lang={catalog.lang}
            label={catalog.copy.list}
            searchLabel={catalog.copy.search}
            noMatchText={catalog.copy.noMatch}
            emptyText={catalog.emptyText}
            scope={catalog.scope}
            figureLabel={catalog.choices.some((option) => option.figure) ? catalog.copy.context : undefined}
            anchor={formRef}
            returnFocus={inputRef}
            open={modelOpen}
            onOpenChange={showModels}
            options={catalog.choices}
            value={catalog.value ?? ''}
            onValueChange={(key) => {
              const chosen = choices?.models.find((entry) => modelKey(entry) === key)
              if (chosen) {onModelChange(chosen)}
            }}
            trigger={
              <Button variant="quiet" style={styles.model} data-testid="model-button" aria-label={`${catalog.copy.choose}: ${catalog.label}`} title={catalog.label}>
                <span {...props(styles.modelLabel)}>{catalog.label}</span>
                <span {...props(styles.caret, modelOpen && styles.caretOpen)}><Icon name="chevron-down" /></span>
              </Button>
            }
          />
          {thinkingShown ? (
            <Button
              variant="quiet"
              style={styles.model}
              data-testid="thinking-button"
              aria-label={thinkingLabel}
              title={thinkingLabel}
              aria-haspopup="listbox"
              aria-expanded={open && thinkingOpen}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => (thinkingOpen ? close() : showThinking())}
            >
              {thinkingLevel}
            </Button>
          ) : null}
        </div>
        {dictation.supported ? (
          <Button
            variant="quiet"
            style={styles.voice}
            data-icon-only=""
            data-testid="dictate-button"
            aria-label={voiceLabel}
            title={voiceLabel}
            aria-pressed={dictation.recording}
            onClick={dictation.toggle}
          >
            <Icon name={dictation.recording ? 'mic-off' : 'mic'} size={20} />
            {dictation.recording ? <span data-testid="dictate-dot" aria-hidden="true" {...props(styles.dot)} /> : null}
          </Button>
        ) : null}
        {running ? <SendButton mode="stop" label="Stop" data-testid="stop-button" onClick={onStop} /> : null}
        {!running || !blank ? <SendButton mode="send" label="Send" data-testid="send-button" disabled={blank || sendDisabled} /> : null}
      </div>
      <ComposerMenu
        id={menuId}
        label={thinkingOpen ? 'Thinking' : trigger?.kind === 'command' ? 'Commands' : 'Files'}
        open={open}
        anchor={formRef}
        options={items}
        activeIndex={activeIndex}
        emptyText={thinkingOpen ? 'No levels' : trigger?.kind === 'command' ? 'No commands' : 'No files'}
        onActiveChange={setActive}
        onSelect={choose}
        onClose={close}
      />
    </form>
  )
}
