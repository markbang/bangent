import { Button, ComposerMenu, composerOptionId, FilePicker, Icon, SearchPicker, SendButton, Textarea } from '@bangent/ui'
import { border, breakpoint, color, focus, pointer, radius, shadow, size, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent, RefObject } from 'react';
import { modelKey } from '@bangent/sdk';
import type { CatalogModel, ModelRef } from '@bangent/sdk';
import type { SessionStats } from '@bangent/protocol'
import { useI18n } from '../i18n/locale'
import { builtinCommands, choiceItems, commandItems, createSendGuard, detectTrigger, fileMention, insertReference, maxMentionFiles, mentionItems, moveIndex, removeTrigger } from './composer-model';
import type { BuiltinCommand, ComposerItem, Trigger } from './composer-model';
import { DraftAttachment } from './draft-attachment'
import { useModelCatalog } from './model-catalog'
import { UsagePopover } from './usage-popover'
import { useFileSearch } from './use-file-search'
import type { FileScope } from './use-file-search'

/** What Pi offers in this session: its models, the current model's thinking levels and its `/` commands. */
export type PiChoices = { models: ReadonlyArray<CatalogModel>; commands: ReadonlyArray<string> }

export interface ComposerProps {
  sessionId?: string
  inputRef: RefObject<HTMLTextAreaElement | null>
  fileScope: FileScope | undefined
  references: ReadonlyArray<string>
  edits?: string
  onRemoveEdits: () => void
  /** Before the first turn, keep selected paths separate so changing projects can drop them. */
  onReference?: (path: string) => void
  onRemoveReference: (path: string) => void
  value: string
  onChange: (value: string) => void
  /** `followUp`: Alt+Enter while Pi answers, to wait until it is done instead of steering it. */
  onSend: (behavior?: 'followUp') => void
  sendDisabled?: boolean
  /** The page is not ready for a message yet, e.g. while the first one starts its session. */
  disabled?: boolean
  /** Focuses the composer whenever this changes, as soon as it can take input, e.g. after the new-session page is opened from a menu. */
  focusRequest?: number
  onStop: () => void
  /** Pi is answering: Stop is offered, and a message sent now steers it. */
  running: boolean
  model: ModelRef | undefined
  thinkingLevel: string | undefined
  thinkingLevels: ReadonlyArray<string> | undefined
  /** Undefined until Pi has answered, null when asking it failed. */
  choices: PiChoices | null | undefined
  /** Asks Pi for its choices again, when a menu opens. */
  onLoadChoices: () => void
  onModelChange: (model: CatalogModel) => void
  onThinkingChange: (level: string) => void
  onCommand: (command: BuiltinCommand) => void
  attachments: ReadonlyArray<File>
  onAttach: (files: Array<File>) => void
  onRemoveAttachment: (index: number) => void
  /** Pi's usage for this session; omitted until it reports it. */
  stats?: SessionStats
  extensions?: ReadonlyArray<[string, string]>
  /** Output tokens per second of the newest finished turn; omitted until there is one. */
  speed?: number
  /** Why the last send did not go out; shown above the input until the next attach or send. */
  error?: string
}

const styles = create({
  form: {
    containerType: 'inline-size',
    display: 'flex',
    flexDirection: 'column',
    gap: space.xs,
    minWidth: 0,
    margin: 0,
    padding: { default: space.sm, [breakpoint.compact]: space.xs },
    backgroundColor: color.surface,
    borderWidth: border.hairline,
    borderStyle: 'solid',
    borderColor: {
      default: color.hairline,
      ':hover:not(:focus-within)': { default: color.hairline, '@media (hover: hover)': color.fieldEdge },
    },
    borderRadius: { default: radius.xl, [breakpoint.compact]: radius.lg },
    boxShadow: shadow.lift,
    WebkitTapHighlightColor: 'transparent',
    outlineOffset: `calc(-1 * ${focus.width})`,
    outlineColor: color.iris,
    outlineWidth: focus.width,
    outlineStyle: { default: 'none', ':has(textarea:focus-visible)': 'solid' },
  },
  edits: {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    paddingInlineStart: space.md,
    backgroundColor: color.surface2,
    borderRadius: radius.md,
    gap: space.xs,
  },
  preview: {
    minWidth: 0,
    paddingBlock: space.sm,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    maxHeight: '20dvh',
    overflowY: 'auto',
    fontSize: type.bodySize,
    lineHeight: type.bodyLineHeight,
  },
  writing: {
    display: 'flex',
    alignItems: 'center',
    minWidth: 0,
    paddingInline: { default: space.xs, [breakpoint.compact]: space.sm },
    paddingBlockStart: { default: space.xs, [breakpoint.compact]: 0 },
  },
  tools: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    flexWrap: { default: 'nowrap', '@container (max-width: 20em)': 'wrap' },
    minWidth: 0,
  },
  context: {
    display: 'flex',
    alignItems: 'center',
    flexBasis: { default: 'auto', '@container (max-width: 20em)': '100%' },
    minWidth: 0,
    marginInlineEnd: 'auto',
    gap: { default: space.xs, '@container (max-width: 24em)': 0 },
  },
  stopSlot: {
    flexShrink: 0,
    inlineSize: { default: size.composerSend, [breakpoint.compact]: size.touchTarget, [breakpoint.stack]: size.touchTarget, [pointer.coarse]: size.touchTarget },
  },
  model: {
    justifyContent: 'flex-start',
    boxSizing: 'border-box',
    minWidth: size.touchTarget,
    paddingInline: { default: space.sm, '@container (max-width: 24em)': space.xs },
    color: color.ink,
    backgroundColor: { default: color.surface2, ':enabled:hover': { default: color.surface2, '@media (hover: hover)': color.surfacePressed }, ':enabled:active': color.surfacePressed },
  },
  homeModel: { minWidth: `clamp(${size.touchTarget}, 8em, 40cqi)` },
  homeModelPending: { width: `clamp(${size.touchTarget}, 8em, 40cqi)` },
  caret: { display: 'inline-flex', flexShrink: 0 },
  caretOpen: { transform: 'rotate(180deg)' },
  modelLabel: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  thinking: {
    flexShrink: 0,
    paddingInline: { default: space.sm, '@container (max-width: 24em)': space.xs },
  },
  attachments: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: space.sm,
    minWidth: 0,
    maxHeight: '20dvh',
    overflowY: 'auto',
    margin: 0,
    padding: space.xs,
    listStyle: 'none',
  },
  chip: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space.xs,
    minWidth: 0,
    maxWidth: '100%',
    paddingInlineStart: space.sm,
    backgroundColor: color.surface2,
    borderRadius: radius.md,
  },
  reference: {
    minWidth: 0,
    overflowWrap: 'anywhere',
    whiteSpace: 'pre-wrap',
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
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
})

export function Composer({
  sessionId,
  inputRef,
  fileScope,
  references,
  edits,
  onRemoveEdits,
  onReference,
  onRemoveReference,
  value,
  onChange,
  onSend,
  sendDisabled,
  disabled,
  focusRequest,
  onStop,
  running,
  model,
  thinkingLevel,
  thinkingLevels,
  choices,
  onLoadChoices,
  onModelChange,
  onThinkingChange,
  onCommand,
  attachments,
  onAttach,
  onRemoveAttachment,
  stats,
  extensions,
  speed,
  error,
}: ComposerProps) {
  const { t } = useI18n()
  const menuId = useId()
  const formRef = useRef<HTMLFormElement>(null)
  const served = useRef<number>(undefined)
  useLayoutEffect(() => {
    if (focusRequest === undefined || served.current === focusRequest) {return}
    const events = new AbortController()
    const { signal } = events
    const finish = () => {
      served.current = focusRequest
      events.abort()
    }
    if (document.hidden || !document.hasFocus()) {finish(); return}
    // A menu can restore focus on its own. Yield only to a new interaction that moves focus, even while disabled.
    let from: Element | null | undefined
    const start = (event: Event) => {if (event.isTrusted) {from = document.activeElement}}
    const end = () => {from = undefined}
    const options = { capture: true, signal }
    for (const name of ['keydown', 'pointerdown']) {window.addEventListener(name, start, options)}
    for (const name of ['keyup', 'click', 'pointercancel']) {window.addEventListener(name, end, options)}
    window.addEventListener('focusin', (event) => {
      if (event.isTrusted && from !== undefined && event.target !== from) {finish()}
    }, options)
    window.addEventListener('blur', finish, { signal })
    document.addEventListener('visibilitychange', finish, { signal })
    if (disabled) {return () => events.abort()}
    const frame = requestAnimationFrame(() => {
      if (signal.aborted) {return}
      finish()
      if (!document.hidden && document.hasFocus()) {inputRef.current?.focus()}
    })
    return () => {
      events.abort()
      cancelAnimationFrame(frame)
    }
  }, [focusRequest, disabled, inputRef])
  const [guard] = useState(createSendGuard)
  // Browsers retarget repeats to the newly focused control, even across drafts.
  const held = useRef(new Set<string>())
  useLayoutEffect(() => {
    const keys = held.current
    const clear = () => keys.clear()
    window.addEventListener('blur', clear)
    document.addEventListener('visibilitychange', clear)
    return () => {
      clear()
      window.removeEventListener('blur', clear)
      document.removeEventListener('visibilitychange', clear)
    }
  }, [sessionId, disabled, focusRequest])
  const pendingCaret = useRef<number | null>(null)
  const [caret, setCaret] = useState(0)
  const [modelOpen, setModelOpen] = useState(false)
  const [thinkingOpen, setThinkingOpen] = useState(false)
  const [dismissedAt, setDismissedAt] = useState<number | null>(null)
  const [active, setActive] = useState(0)
  const [focused, setFocused] = useState(false)

  useLayoutEffect(() => {
    const input = inputRef.current
    if (input && pendingCaret.current !== null) {
      input.setSelectionRange(pendingCaret.current, pendingCaret.current)
      pendingCaret.current = null
    }
  }, [value, inputRef])

  const catalog = useModelCatalog(choices === null ? null : choices?.models, model)
  const candidate = modelOpen || thinkingOpen ? null : detectTrigger(value, caret)
  // Built-ins such as /new run from the menu, before the form's send guard.
  const trigger = candidate?.kind === 'command' && references.length ? null : candidate
  const open = focused && (thinkingOpen || (trigger !== null && trigger.start !== dismissedAt))
  const files = useFileSearch(fileScope, open && trigger?.kind === 'mention' ? trigger.query : null)
  const fileStatus = files === null ? t('common.loading') : 'error' in files ? files.error : t('compose.noFiles')
  const commandsWanted = focused && trigger?.kind === 'command'
  const loadCommandChoices = useEffectEvent(onLoadChoices)
  useEffect(() => {
    if (commandsWanted) {loadCommandChoices()}
  }, [commandsWanted])
  const items: Array<ComposerItem> = thinkingOpen
    ? choiceItems('thinking', thinkingLevels ?? [], thinkingLevel)
    : trigger?.kind === 'mention'
      ? mentionItems(files && !('error' in files) ? files.slice(0, maxMentionFiles) : [], trigger.query)
      : trigger?.kind === 'command' ? commandItems(choices?.commands ?? [], trigger.query) : []
  const activeIndex = Math.min(active, Math.max(items.length - 1, 0))
  const thinkingShown = thinkingLevel !== undefined && (thinkingLevels?.length ?? 0) > 1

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
    if (trigger.kind === 'mention' && onReference) {
      onReference(item.label)
      setDraft(value.slice(0, trigger.start) + value.slice(trigger.end), trigger.start)
      focusInput()
      return
    }
    const next = insertReference(value, trigger, item.insert)
    setDraft(next.value, next.caret)
    focusInput()
  }

  const blank = value.trim() === '' && attachments.length === 0 && references.length === 0 && !edits
  const messageLabel = t('compose.message')
  /** While Pi works, the field says what sending does now, and on a keyboard how to wait for the answer instead. */
  const placeholder = !running ? messageLabel
    : typeof window !== 'undefined' && window.matchMedia('(pointer: fine)').matches ? t('compose.steerOrWait') : t('compose.steer')
  const thinkingLabel = t('compose.thinkingLevel', { level: thinkingLevel ?? '' })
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
      if (event.key === 'Enter' && !event.shiftKey && files === null) {
        event.preventDefault()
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
      aria-label={t('compose.label')}
      lang={catalog.lang}
      data-testid="composer"
      {...props(styles.form)}
      onBlurCapture={() => held.current.clear()}
      onKeyUpCapture={(event) => held.current.delete(event.code || event.key)}
      onKeyDownCapture={(event) => {
        const { target, key } = event
        const submitButton = 'tagName' in target && target.tagName === 'BUTTON' && 'type' in target && target.type === 'submit'
        if (target !== inputRef.current && !submitButton) {return}
        if (key.length !== 1 && key !== 'Enter' && key !== 'Backspace' && key !== 'Delete') {return}
        if (guard.isComposing(event.nativeEvent)) {return}
        const code = event.code || key
        if (!event.repeat) {held.current.add(code)}
        else if (!held.current.has(code)) {
          event.preventDefault()
          event.stopPropagation()
        }
      }}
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
      {attachments.length > 0 || references.length > 0 ? (
        <ul aria-label={references.length ? t('compose.files') : t('compose.attachments')} {...props(styles.attachments)}>
          {references.map((path) => (
            <li key={`reference:${path}`} {...props(styles.chip)}>
              <span {...props(styles.reference)}>{fileMention(path)}</span>
              <Button variant="quiet" disabled={disabled} aria-label={t('compose.removeReference', { name: path })}
                onClick={() => { onRemoveReference(path); focusInput() }}>
                <Icon name="x" />
              </Button>
            </li>
          ))}
          {attachments.map((file, index) => (
            <li key={`${index}-${file.name}`} data-testid="attachment-chip" {...props(styles.chip)}>
              <DraftAttachment file={file}
                label={attachments.some((other, i) => i !== index && other.name === file.name) ? `${file.name} (${index + 1})` : file.name}
                onRemove={() => { onRemoveAttachment(index); focusInput() }} />
            </li>
          ))}
        </ul>
      ) : null}
      {edits && <div {...props(styles.edits)}>
        <span role="status" {...props(styles.preview)}>{edits}</span>
        <Button type="button" variant="quiet" aria-label={t('compose.removeEdits')}
          onClick={() => { onRemoveEdits(); focusInput() }}>
          <Icon name="x" />
        </Button>
      </div>}
      <div {...props(styles.writing)}>
        <Textarea
          embedded
          ref={inputRef}
          testId="composer-input"
          aria-label={messageLabel}
          placeholder={placeholder}
          rows={2}
          enterKeyHint="send"
          disabled={disabled}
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
      <div {...props(styles.tools)}>
        <div inert={disabled} {...props(styles.context)}>
          <FilePicker label={t('compose.attach')} onFiles={onAttach} testIds={{ button: 'attach-button', input: 'attach-input' }} />
          <SearchPicker
            align="start"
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
              <Button variant="quiet" style={[styles.model, sessionId === undefined && styles.homeModel, sessionId === undefined && !model && styles.homeModelPending]}
                data-testid="model-button" aria-label={`${catalog.copy.choose}: ${catalog.label}`} title={catalog.label}>
                <span {...props(styles.modelLabel)}>{catalog.label}</span>
                <span {...props(styles.caret, modelOpen && styles.caretOpen)}><Icon name="chevron-down" /></span>
              </Button>
            }
          />
          {thinkingShown ? (
            <Button
              variant="quiet"
              data-testid="thinking-button"
              style={styles.thinking}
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
        {sessionId !== undefined || stats ? <UsagePopover stats={stats} speed={speed} extensions={extensions} /> : null}
        <div {...props(styles.stopSlot)}>
          {running ? <SendButton mode="stop" label={t('compose.stop')} data-testid="stop-button" onClick={onStop} /> : null}
        </div>
        <SendButton mode="send" label={t('compose.send')} data-testid="send-button" disabled={blank || sendDisabled} />
      </div>
      <ComposerMenu
        id={menuId}
        label={thinkingOpen ? t('compose.thinking') : trigger?.kind === 'command' ? t('compose.commands') : t('compose.files')}
        open={open}
        anchor={formRef}
        options={items}
        activeIndex={activeIndex}
        emptyText={thinkingOpen ? t('compose.noLevels') : trigger?.kind === 'command' ? t('compose.noCommands') : fileStatus}
        onActiveChange={setActive}
        onSelect={choose}
        onClose={close}
      />
    </form>
  )
}
