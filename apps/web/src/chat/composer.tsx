import { Button, ComposerMenu, composerOptionId, FilePicker, Icon, SearchPicker, SendButton, Textarea } from '@bangent/ui'
import { border, breakpoint, color, focus, radius, size, space, type } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import {
  appendTranscript,
  commandItems,
  createSendGuard,
  detectTrigger,
  insertReference,
  maxMentionFiles,
  mentionItems,
  moveIndex,
  removeTrigger,
  type ComposerItem,
  type SlashCommand,
  type Trigger,
} from './composer-model'
import { useModelCatalog } from './model-catalog'
import { finalTranscript, speechRecognition, type SpeechRecognitionLike } from './speech'
import { api } from '../api'

export type SandboxCommand = Extract<SlashCommand, 'pause' | 'resume'>

export interface ComposerProps {
  value: string
  onChange: (value: string) => void
  onSend: () => void
  onStop: () => void
  streaming: boolean
  sessions: readonly { id: string; title: string }[]
  model: string
  onModelChange: (model: string) => void
  onCommand: (command: SandboxCommand) => void
  attachments: readonly File[]
  onAttach: (files: File[]) => void
  onRemoveAttachment: (index: number) => void
  /** Why the last send did not go out; shown above the input until the next attach or send. */
  error?: string
}

const narrowWritingLine = '@container (max-width: 18em)'

const styles = stylex.create({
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
    minWidth: { default: 0, [breakpoint.compact]: size.touchTarget },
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
    width: { default: size.control, [breakpoint.compact]: size.touchTarget },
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

/** Files under the server's root matching `query`; empty while closed and on any error. */
function useWorkspaceFiles(query: string | null): readonly string[] {
  const [files, setFiles] = useState<readonly string[]>([])
  useEffect(() => {
    if (query === null) return
    const abort = new AbortController()
    const timer = setTimeout(() => {
      api.files
        .search(query, { signal: abort.signal })
        .then((next) => setFiles(next.slice(0, maxMentionFiles)))
        .catch(() => {
          if (!abort.signal.aborted) setFiles([])
        })
    }, fileQueryDelayMs)
    return () => {
      clearTimeout(timer)
      abort.abort()
    }
  }, [query])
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
  value,
  onChange,
  onSend,
  onStop,
  streaming,
  sessions,
  model,
  onModelChange,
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
  const [modelOpen, setModelOpen] = useState(false)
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

  const catalog = useModelCatalog(model)
  const trigger = modelOpen ? null : detectTrigger(value, caret)
  const open = focused && trigger !== null && trigger.start !== dismissedAt
  const files = useWorkspaceFiles(open && trigger?.kind === 'mention' ? trigger.query : null)
  const items: ComposerItem[] = trigger?.kind === 'mention'
    ? mentionItems(files, sessions, trigger.query)
    : trigger?.kind === 'command' ? commandItems(trigger.query) : []
  const activeIndex = Math.min(active, Math.max(items.length - 1, 0))

  const focusInput = () => inputRef.current?.focus()

  const setDraft = (next: string, nextCaret: number) => {
    pendingCaret.current = nextCaret
    setCaret(nextCaret)
    onChange(next)
  }

  const close = () => {
    if (trigger) setDismissedAt(trigger.start)
    focusInput()
  }

  const showModels = (next: boolean) => {
    if (next) catalog.refresh()
    setModelOpen(next)
  }

  const runCommand = (command: SlashCommand, token: Trigger) => {
    if (command === 'clear') setDraft('', 0)
    else {
      const next = removeTrigger(value, token)
      setDraft(next.value, next.caret)
    }
    if (command === 'model') return showModels(true)
    if (command !== 'clear') onCommand(command)
    focusInput()
  }

  const choose = (index: number) => {
    const item = items[index]
    if (!item || !trigger) return
    if (trigger.kind === 'command') {
      runCommand(item.insert.slice(1) as SlashCommand, trigger)
      return
    }
    const next = insertReference(value, trigger, item.insert)
    setDraft(next.value, next.caret)
    focusInput()
  }

  const blank = value.trim() === '' && attachments.length === 0
  const inline = value === '' && attachments.length === 0 && !error && !streaming && !dictation.recording
  const zh = catalog.lang === 'zh'
  const messageLabel = zh ? '消息' : 'Message'
  const voiceLabel = dictation.recording ? (zh ? '停止听写' : 'Stop dictation') : (zh ? '听写' : 'Dictate')
  const submit = () => {
    if (!streaming && !blank) onSend()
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
    submit()
  }

  return (
    <form
      ref={formRef}
      aria-label={zh ? '编写消息' : 'Compose message'}
      lang={catalog.lang}
      data-testid="composer"
      {...stylex.props(styles.form, inline && styles.inline)}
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
      <div {...stylex.props(styles.writing, inline && styles.inlineWriting)}>
        <Textarea
          embedded
          ref={inputRef}
          testId="composer-input"
          aria-label={messageLabel}
          placeholder={dictation.recording ? (zh ? '正在听写…' : 'Listening…') : messageLabel}
          rows={1}
          value={value}
          popup={{ id: menuId, open, activeId: items.length > 0 ? composerOptionId(menuId, activeIndex) : undefined }}
          onChange={(event) => {
            const next = event.target.value
            const nextCaret = event.target.selectionStart
            const nextTrigger = detectTrigger(next, nextCaret)
            if (!nextTrigger || nextTrigger.start !== dismissedAt) setDismissedAt(null)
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
          onBlur={() => setFocused(false)}
        />
      </div>
      <div {...stylex.props(styles.tools, inline && styles.inlineTools)}>
        <div {...stylex.props(styles.context)}>
          <FilePicker label={zh ? '添加附件' : 'Attach files'} onFiles={onAttach} testIds={{ button: 'attach-button', input: 'attach-input' }} />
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
            value={model}
            onValueChange={onModelChange}
            trigger={
              <Button variant="quiet" style={styles.model} data-testid="model-button" aria-label={`${catalog.copy.choose}: ${catalog.label}`} title={catalog.label}>
                <span {...stylex.props(styles.modelLabel)}>{catalog.label}</span>
                <span {...stylex.props(styles.caret, modelOpen && styles.caretOpen)}><Icon name="chevron-down" /></span>
              </Button>
            }
          />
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
            {dictation.recording ? <span data-testid="dictate-dot" aria-hidden="true" {...stylex.props(styles.dot)} /> : null}
          </Button>
        ) : null}
        {streaming ? (
          <SendButton mode="stop" label={zh ? '停止' : 'Stop'} data-testid="stop-button" onClick={onStop} />
        ) : (
          <SendButton mode="send" label={zh ? '发送' : 'Send'} data-testid="send-button" disabled={blank} />
        )}
      </div>
      <ComposerMenu
        id={menuId}
        label={trigger?.kind === 'command' ? 'Commands' : 'References'}
        open={open}
        anchor={formRef}
        options={items}
        activeIndex={activeIndex}
        emptyText={trigger?.kind === 'command' ? 'No commands' : 'No files'}
        onActiveChange={setActive}
        onSelect={choose}
        onClose={close}
      />
    </form>
  )
}
