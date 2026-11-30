import type { SessionRecord, UiAnswer, UiDialog, UiRequest } from '@bangent/protocol'
import type { ExtensionUIContext, ExtensionUIDialogOptions } from '@earendil-works/pi-coding-agent'

type Open = { settle: (answer: UiAnswer) => void }

/** A dialog as an extension asks it, before bangent gives it an id. */
type RequestFields<R extends UiRequest> = R extends UiRequest ? Omit<R, 'type' | 'id' | 'timeout'> : never
type Ask = RequestFields<UiDialog>
type Notice = RequestFields<Exclude<UiRequest, UiDialog>>

const themeKey = Symbol.for('@earendil-works/pi-coding-agent:theme')

/**
 * Pi's extension UI on a page, as RPC mode offers it on a pipe (`pi docs/rpc-extension-ui.md`): dialogs and notices become
 * `extension_ui_request` records; what needs a terminal (custom components, footers, raw input) is not available. A dialog
 * that ends without an answer (its timeout, its signal, the session closing) is closed for every page with `bangent_ui_closed`.
 */
export class PiUi {
  readonly #emit: (record: SessionRecord) => void
  readonly #open = new Map<string, Open>()

  constructor(emit: (record: SessionRecord) => void) {
    this.#emit = emit
  }

  /** Answers an open dialog; false when it is no longer open. */
  answer(id: string, answer: UiAnswer): boolean {
    const open = this.#open.get(id)
    if (!open) {return false}
    open.settle(answer)
    return true
  }

  /** Ends every open dialog as cancelled. */
  cancelAll(): void {
    const pending = [...this.#open.values()]
    for (const open of pending) {open.settle({ cancelled: true })}
  }

  #dialog<T>(request: Ask, options: ExtensionUIDialogOptions | undefined, read: (answer: UiAnswer) => T): Promise<T> {
    const cancelled = read({ cancelled: true })
    if (options?.signal?.aborted) {return Promise.resolve(cancelled)}
    const id = crypto.randomUUID()
    return new Promise<T>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const onAbort = () => settle({ cancelled: true })
      const settle = (answer: UiAnswer) => {
        if (!this.#open.delete(id)) {return}
        clearTimeout(timer)
        options?.signal?.removeEventListener('abort', onAbort)
        this.#emit({ type: 'bangent_ui_closed', id })
        resolve(read(answer))
      }
      this.#open.set(id, { settle })
      options?.signal?.addEventListener('abort', onAbort, { once: true })
      if (options?.timeout) {timer = setTimeout(onAbort, options.timeout)}
      this.#emit({ ...request, type: 'extension_ui_request', id, ...(options?.timeout && { timeout: options.timeout }) })
    })
  }

  #notice(request: Notice): void {
    this.#emit({ ...request, type: 'extension_ui_request', id: crypto.randomUUID() })
  }

  readonly context: ExtensionUIContext = {
    select: (title, options, opts) => this.#dialog({ method: 'select', title, options }, opts, (a) => ('value' in a ? a.value : undefined)),
    confirm: (title, message, opts) => this.#dialog({ method: 'confirm', title, message }, opts, (a) => ('confirmed' in a ? a.confirmed : false)),
    input: (title, placeholder, opts) => this.#dialog({ method: 'input', title, ...(placeholder !== undefined && { placeholder }) }, opts, (a) => ('value' in a ? a.value : undefined)),
    editor: (title, prefill) => this.#dialog({ method: 'editor', title, ...(prefill !== undefined && { prefill }) }, undefined, (a) => ('value' in a ? a.value : undefined)),
    notify: (message, type) => this.#notice({ method: 'notify', message, ...(type && { notifyType: type }) }),
    setStatus: (key, text) => this.#notice({ method: 'setStatus', statusKey: key, ...(text !== undefined && { statusText: text }) }),
    setWidget: (key: string, content: unknown, options?: { placement?: 'aboveEditor' | 'belowEditor' }) => {
      if (content !== undefined && !Array.isArray(content)) {return}
      this.#notice({ method: 'setWidget', widgetKey: key, ...(content && { widgetLines: content }), ...(options?.placement && { widgetPlacement: options.placement }) })
    },
    setTitle: (title) => this.#notice({ method: 'setTitle', title }),
    setEditorText: (text) => this.#notice({ method: 'set_editor_text', text }),
    pasteToEditor: (text) => this.#notice({ method: 'set_editor_text', text }),
    getEditorText: () => '',
    onTerminalInput: () => () => {},
    setWorkingMessage: () => {},
    setWorkingVisible: () => {},
    setWorkingIndicator: () => {},
    setHiddenThinkingLabel: () => {},
    setFooter: () => {},
    setHeader: () => {},
    // Pi's RPC implementation resolves undefined for unsupported custom UIs, despite the SDK's Promise<T>.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    custom: async () => undefined as never,
    addAutocompleteProvider: () => {},
    setEditorComponent: () => {},
    getEditorComponent: () => undefined,
    get theme() {
      return (globalThis as Record<symbol, ExtensionUIContext['theme']>)[themeKey]
    },
    getAllThemes: () => [],
    getTheme: () => undefined,
    setTheme: () => ({ success: false, error: 'Themes are not available on the page' }),
    getToolsExpanded: () => false,
    setToolsExpanded: () => {},
  }
}
