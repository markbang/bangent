import { ApiError, messageCount } from '@bangent/sdk';
import type { ImageContent } from '@bangent/sdk';
import { Button, focusRing, Icon, IconButton, visuallyHidden } from '@bangent/ui'
import { border, breakpoint, color, pointer, radius, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode, RefObject } from 'react';
import { reader } from './use-file-search'
import type { FileScope } from './use-file-search'
import { useI18n } from '../i18n/locale'
import type { Translate } from '../i18n/translate'
import { page } from '../page-styles'
import { changedPreview, mentionedPath } from './file-index';
import type { FileIndex, PreviewSession } from './file-index';
import { FileBrowser, fileIcon } from './file-browser'
import { FileText, formattedFile } from './file-text'
import { isPreviewImage, staticDocument } from './static-preview'

export type PreviewTarget = { path: string } | { image: ImageContent; label: string }
export const PreviewContext = createContext<{ cwd: string; files: FileIndex; open: (target: PreviewTarget) => void } | null>(null)
const styles = create({
  link: {
    WebkitTapHighlightColor: 'transparent',
    display: 'inline',
    paddingBlock: { default: 0, [breakpoint.compact]: space.lg, [breakpoint.stack]: space.lg, [pointer.coarse]: space.lg },
    paddingInline: space.xs,
    borderRadius: radius.sm,
    backgroundColor: { default: 'transparent', ':hover': color.surface2, ':active': color.surfacePressed },
    color: color.iris,
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: 'inherit',
    fontWeight: 'normal',
    textDecorationLine: { default: 'none', ':hover': 'underline' },
    textUnderlineOffset: '0.16em',
    overflowWrap: 'anywhere',
    cursor: 'pointer',
    boxDecorationBreak: 'clone',
  },
  thumb: { display: 'block', height: 'auto', paddingInline: 0, paddingBlock: 0, cursor: 'zoom-in' },
  thumbImage: { display: 'block', width: '18rem', maxWidth: '100%', height: 'auto', aspectRatio: '3 / 2', objectFit: 'contain' },
  panel: { minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', flexGrow: 1, gap: space.sm, overflow: 'hidden' },
  edge: { padding: space.lg, backgroundColor: color.paper },
  workspace: {
    position: 'fixed', inset: 0, zIndex: 1, flexDirection: 'row', gap: 0, backgroundColor: color.surface,
    paddingInlineStart: 'env(safe-area-inset-left)', paddingInlineEnd: 'env(safe-area-inset-right)',
    paddingBlockStart: 'env(safe-area-inset-top)', paddingBlockEnd: 'env(safe-area-inset-bottom)',
  },
  sidebar: { width: 'clamp(16rem, 24vw, 22rem)', flexGrow: 0, flexShrink: 0, backgroundColor: color.paper, padding: space.lg },
  paper: { backgroundColor: color.surface },
  hidden: { display: 'none' },
  reader: { padding: space.xl, gap: space.lg },
  placeholder: { margin: 'auto', color: color.ink3 },
  tabs: { display: 'flex', gap: space.xs, overflowX: 'auto', flexShrink: 0, padding: space.xs },
  tab: { display: 'flex', gap: space.xs, alignItems: 'center', maxWidth: '19rem', flexShrink: 0, borderRadius: radius.md },
  activeTab: { backgroundColor: color.surface2 },
  tabName: { overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 },
  tabButton: { minWidth: 0, color: color.ink },
  spacer: { flexGrow: 1 },
  toolbar: { display: 'flex', flexWrap: 'wrap', gap: space.xs, alignItems: 'center' },
  leading: { marginInlineEnd: 'auto' },
  error: { color: color.bad, overflowWrap: 'anywhere' },
  actions: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: space.sm, flexWrap: 'wrap', marginBlockStart: 'auto', paddingBlockStart: space.xs },
  path: {
    margin: 0,
    flexShrink: 0,
    maxHeight: '20dvh',
    overflow: 'auto',
    overflowWrap: 'anywhere',
    whiteSpace: 'pre-wrap',
    paddingBlockEnd: space.md,
    borderBlockEndWidth: border.hairline,
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: color.hairline,
    fontWeight: type.headingWeight,
  },
  parent: { color: color.ink2, fontWeight: 'normal' },
  frame: { flexGrow: 1, minHeight: 0, width: '100%', borderWidth: 0, backgroundColor: color.surface },
  scroll: { flexGrow: 1, minHeight: 0, overflow: 'auto', overscrollBehavior: 'contain' },
  fit: { display: 'block', maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' },
  natural: { maxWidth: 'none', maxHeight: 'none' },

})

/** `path` as a button that opens the file, once the project is known to hold it; plain text otherwise. */
export function FileLink({ path, children }: { path: string; children?: ReactNode }) {
  const preview = useContext(PreviewContext)
  const relative = preview ? mentionedPath(path, preview.cwd) : undefined
  useEffect(() => { if (preview && relative) {preview.files.ask(relative)} }, [preview, relative])
  const exists = useSyncExternalStore(
    preview?.files.subscribe ?? noSubscription,
    () => (relative ? preview?.files.has(relative) : false) === true,
    () => false,
  )
  if (!preview || !relative || !exists) {return <>{children ?? path}</>}
  const open = () => preview.open({ path: relative })
  return (
    <span
      role="button"
      tabIndex={0}
      onClick={open}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          open()
        }
      }}
      {...props(styles.link, focusRing.ring)}
    >
      {children ?? path}
    </span>
  )
}

const noSubscription = () => () => {}

/** A tool's image, shown where the tool ran; opens full size in the panel. */
export function ToolImage({ image, label }: { image: ImageContent; label: string }) {
  const preview = useContext(PreviewContext)
  if (!isPreviewImage(image.mimeType)) {return null}
  const thumbnail = <img alt={label} width={288} height={192} src={`data:${image.mimeType};base64,${image.data}`} {...props(styles.thumbImage)} />
  return preview ? <Button variant="quiet" aria-label={label} style={styles.thumb} onClick={() => preview.open({ image, label })}>{thumbnail}</Button> : thumbnail
}

type Content = { html: string; text: string } | { src: string } | { text: string }
type PreviewRead = { revision: number; file?: Blob | undefined; content?: Content; error?: string }

function failure(error: unknown, t: Translate, hasContent: boolean): string {
  const reason = error instanceof ApiError && error.status === 413 ? t('files.tooLarge')
    : error instanceof ApiError && error.status === 415 ? t('files.binary') : undefined
  if (!hasContent) {return reason ?? t('files.unavailable')}
  return reason ? `${reason} ${t('files.stale')}` : t('files.stale')
}

/** Keep the same browser and reader mounted when the right column grows into a workspace. */
export function FilePanel({ scope, session, selectSession, target, open, back, close, mobile, reference, full, toggleFull }: {
  scope: FileScope
  session: PreviewSession | undefined
  reference: ((path: string) => void) | undefined
  selectSession: (id: string) => void
  target: PreviewTarget | null
  open: (target: PreviewTarget) => void
  back: () => void
  close: () => void
  mobile: boolean
  full: boolean
  toggleFull: () => void
}) {
  const { t } = useI18n()
  const heading = useRef<HTMLHeadingElement>(null)
  const [tabs, setTabs] = useState<Array<string>>([])
  const current = target && 'path' in target ? target.path : undefined
  const browsing = full || !target
  const [visited, setVisited] = useState(browsing)
  if (!visited && browsing) {setVisited(true)}
  if (current && !tabs.includes(current)) {setTabs([...tabs, current])}
  function removeTab(path: string) {
    const next = tabs.filter(file => file !== path)
    setTabs(next)
    if (path === current) {
      const adjacent = next[Math.min(tabs.indexOf(path), next.length - 1)]
      if (adjacent) {open({ path: adjacent })}
      else {back()}
    }
  }
  const tabStrip = useRef<HTMLElement>(null)
  useEffect(() => {
    if (target) {heading.current?.focus({ preventScroll: true })}
    tabStrip.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [target, full])
  const expand = <IconButton name={full ? 'collapse' : 'expand'} label={t(full ? 'files.collapse' : 'files.expand')} onClick={toggleFull} />
  return <section aria-label={t('nav.files')} onKeyDown={event => {
    if (!mobile && event.key === 'Escape') {if (full) {toggleFull()} else {close()}}
  }} {...props(styles.panel, !mobile && !full && styles.edge, !full && !!target && styles.paper, full && styles.workspace)}>
    <div {...props(styles.panel, full && styles.sidebar, !browsing && styles.hidden)}>
      {mobile ? <span id="file-browser-title" {...props(visuallyHidden.root)}>{t('nav.files')}</span> :
        <div {...props(styles.toolbar)}>
          <h2 id="file-browser-title" {...props(page.heading, styles.leading)}>{t('nav.files')}</h2>
          {expand}
          <IconButton name="x" label={t('nav.closeFiles')} onClick={close} />
        </div>}
      {visited && <FileBrowser scope={scope} mobile={mobile} selectSession={selectSession} current={current} visible={browsing} open={path => open({ path })} />}
    </div>
    {(target || full) && <div {...props(styles.panel, full && styles.reader)}>
      {full && tabs.length > 0 && <nav ref={tabStrip} aria-label={t('files.openTabs')} {...props(styles.tabs)}>
        {tabs.map(path => <div key={path} {...props(styles.tab, path === current && styles.activeTab)}>
          <Button variant="quiet" title={path} aria-label={path} aria-current={current === path || undefined} style={styles.tabButton}
            onClick={() => {if (current !== path) {open({ path })}}}>
            <Icon name={fileIcon(path)} /><span {...props(styles.tabName)}>{path.split('/').at(-1)}</span>
          </Button>
          <IconButton name="x" label={t('files.closeTab', { name: path })} onClick={() => removeTab(path)} />
        </div>)}
      </nav>}
      {target ? <FileView scope={scope} session={session} target={target} back={back} close={close} mobile={mobile}
        heading={heading} reference={reference} full={full} expand={expand} /> : <p {...props(styles.placeholder)}>{t('files.choose')}</p>}
    </div>}
  </section>
}

function FileView({ scope, session, target, back, close, mobile, heading, reference, full, expand }: {
  scope: FileScope
  session: PreviewSession | undefined
  reference: ((path: string) => void) | undefined
  target: PreviewTarget
  back: () => void
  close: () => void
  mobile: boolean
  heading: RefObject<HTMLHeadingElement | null>
  full: boolean
  expand: ReactNode
}) {
  const { t } = useI18n()
  const [read, setRead] = useState<PreviewRead>()
  const [source, setSource] = useState(false)
  const [natural, setNatural] = useState(false)
  const label = 'path' in target ? target.path : target.label
  const nameStart = 'path' in target ? label.lastIndexOf('/') + 1 : 0
  const end = session ? session.base + messageCount(session.messages) : 0
  const [{ target: previous, end: from, revision }, setRequest] = useState({ target, end, revision: 0 })
  if (previous !== target) {
    setRequest({ target, end, revision: 0 })
    setRead(undefined)
    setNatural(false)
    setSource(false)
  } else if (from !== end) {
    const changed = session && 'path' in target && changedPreview(session, target.path, from)
    setRequest({ target, end, revision: changed ? revision + 1 : revision })
  }
  const refresh = () => setRequest(current => ({ ...current, revision: current.revision + 1 }))
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let file: Blob | undefined
    async function load(): Promise<Content> {
      if ('image' in target) {return { src: `data:${target.image.mimeType};base64,${target.image.data}` }}
      const preview = (path: string) => reader(scope).preview(scope.id, path, { signal })
      const blob = await preview(target.path)
      file = blob
      signal.throwIfAborted()
      if (blob.type === 'text/html') {
        const text = await blob.text()
        return { text, html: await staticDocument(text, preview, target.path, signal) }
      }
      if (blob.type.startsWith('text/')) {return { text: await blob.text() }}
      if (!isPreviewImage(blob.type)) {throw new Error(t('files.unsupported'))}
      return { src: URL.createObjectURL(blob) }
    }
    void load().then(content => {
      if (!signal.aborted) {setRead({ revision, content, file })}
      else if ('src' in content && content.src.startsWith('blob:')) {URL.revokeObjectURL(content.src)}
    }).catch((error: unknown) => {
      if (!signal.aborted) {setRead(last => ({ revision, content: last?.content, file: last?.file, error: failure(error, t, last?.content !== undefined) }))}
    })
    return () => controller.abort()
  }, [scope, target, revision, t])
  const content = read?.content
  const src = content && 'src' in content ? content.src : undefined
  useEffect(() => () => {if (src?.startsWith('blob:')) {URL.revokeObjectURL(src)}}, [src])
  const pending = read?.revision !== revision
  function download(file: Blob) {
    const url = URL.createObjectURL(file.slice(0, file.size, 'application/octet-stream'))
    const link = document.createElement('a')
    link.download = label.slice(nameStart)
    link.href = url
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }
  const cite = 'path' in target && content ? (
    <Button variant="fill" disabled={!reference} onClick={() => reference?.(target.path)}>{t('files.reference')}</Button>
  ) : null
  return <>
    <div {...props(styles.toolbar)}>
      {full ? <Button variant="quiet" style={styles.leading} onClick={close}><Icon name="arrow-left" />{t('common.backToChat')}</Button> :
        <Button variant="quiet" style={styles.leading} onClick={back}><Icon name="arrow-left" />{t('files.all')}</Button>}
      {content && 'text' in content && formattedFile(label) && <Button variant="quiet" onClick={() => setSource(value => !value)}>{t(source ? 'files.render' : 'files.sourceCode')}</Button>}
      {content && 'src' in content ? <Button variant="quiet" aria-pressed={natural} onClick={() => setNatural(!natural)}>1:1</Button> : null}
      {'path' in target ? <IconButton name="rotate-ccw" label={t('files.refresh')} onClick={refresh} /> : null}
      {!mobile && !full && <>{expand}<IconButton name="x" label={t('nav.closeFiles')} onClick={close} /></>}
    </div>
    <h2 ref={heading} tabIndex={-1} title={label} {...props(page.mono, styles.path)}>
      {nameStart > 0 && <span {...props(styles.parent)}>{label.slice(0, nameStart)}</span>}{label.slice(nameStart)}
    </h2>
    {!pending && read.error && (
      <div {...props(styles.toolbar)}>
        <span role="alert" {...props(styles.error)}>{read.error}</span>
        {'path' in target && <Button onClick={refresh}>{t('common.retry')}</Button>}
      </div>
    )}
    {!content ? null : 'html' in content && !source ?
      <iframe title={label} sandbox="" referrerPolicy="no-referrer" srcDoc={content.html} {...props(styles.frame)} /> :
      'text' in content ? <div tabIndex={0} role="group" aria-label={label} {...props(styles.scroll, focusRing.ring)}><FileText path={label} text={content.text} source={source} /></div> :
      <div {...props(styles.scroll)}><img alt={label} src={content.src} onError={() => setRead({ revision, error: t('files.unavailable') })} {...props(styles.fit, natural && styles.natural)} /></div>}
    {pending && <span role="status">{t(content ? 'files.refreshing' : 'common.loading')}</span>}
    {mobile || cite ? <div {...props(styles.actions)}>
      {read?.file && <IconButton name="download" label={t('files.download')} onClick={() => {if (read.file) {download(read.file)}}} />}
      <span {...props(styles.spacer)} />
      {mobile && <Button onClick={close}>{t('nav.closeFiles')}</Button>}
      {cite}
    </div> : null}
  </>
}
