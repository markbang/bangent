import { ApiError } from '@bangent/sdk';
import type { DirectoryList, ImageContent } from '@bangent/sdk';
import { Button, focusRing, Icon, IconButton, TextInput } from '@bangent/ui'
import { border, breakpoint, color, pointer, radius, size, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode, RefObject } from 'react';
import { reader, useFileSearch } from './use-file-search'
import type { FileScope } from './use-file-search'
import { useI18n } from '../i18n/locale'
import type { Translate } from '../i18n/translate'
import { page } from '../page-styles'
import { changedPreview, mentionedPath } from './file-index';
import type { FileIndex, PreviewSession } from './file-index';
import { recentRows } from './recent-edits'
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
  edge: { padding: space.lg },
  toolbar: { display: 'flex', flexWrap: 'wrap', gap: space.xs, alignItems: 'center' },
  leading: { marginInlineEnd: 'auto' },
  error: { color: color.bad, overflowWrap: 'anywhere' },
  actions: { display: 'flex', justifyContent: 'flex-end', gap: space.sm, flexWrap: 'wrap', marginBlockStart: 'auto', paddingBlockStart: space.xs },
  close: { borderColor: color.fieldEdge },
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
  text: { margin: 0, fontFamily: type.monoFont, fontSize: type.monoSize, lineHeight: type.monoLineHeight, whiteSpace: 'pre', tabSize: 2 },
  list: { margin: 0, padding: 0, listStyle: 'none', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)' },
  branch: {
    marginInlineStart: `clamp(0%, 100% - 10rem, ${space.md})`,
    borderInlineStartWidth: border.hairline,
    borderInlineStartColor: color.hairline,
    borderInlineStartStyle: 'solid',
  },
  file: {
    minHeight: { default: size.control, [breakpoint.stack]: size.touchTarget, [pointer.coarse]: size.touchTarget },
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
    fontWeight: 'normal',
    color: color.ink,
    outlineOffset: `calc(-1 * ${border.rule})`,
  },
  folder: { fontWeight: type.controlWeight },
  recent: { marginBlockEnd: space.sm, paddingBlockEnd: space.sm, borderBlockEndWidth: border.hairline, borderBlockEndColor: color.hairline, borderBlockEndStyle: 'solid' },
  recentHeading: { margin: 0, paddingInline: space.sm, paddingBlock: space.xs, color: color.ink2, fontSize: type.captionSize, lineHeight: type.captionLineHeight, fontWeight: type.controlWeight },
  recentRow: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', alignItems: 'center', minWidth: 0 },
  recentPath: { flexDirection: 'column', alignItems: 'flex-start', justifyContent: 'center', gap: 0 },
  leaf: { paddingInlineStart: space.x2l },
  name: { minWidth: 0, maxWidth: '100%', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
  caret: { display: 'inline-flex', flexShrink: 0, transform: 'rotate(-90deg)' },
  expanded: { transform: 'none' },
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

type TreeProps = { scope: FileScope; selectSession: (id: string) => void; open: (target: PreviewTarget) => void; expanded: ReadonlySet<string>; toggle: (path: string) => void }

function Directory({ path, ...tree }: TreeProps & { path: string }) {
  const { t } = useI18n()
  const [listing, setListing] = useState<DirectoryList | 'error' | null>(null)
  useEffect(() => {
    const abort = new AbortController()
    const options = { signal: abort.signal }
    const files = reader(tree.scope)
    const request = path
      ? files.directory(tree.scope.id, path, options).then((entries) => ({ entries }))
      : files.rootDirectory(tree.scope.id, options)
    request.then((result) => {
      if (!abort.signal.aborted) {setListing(result)}
    }).catch(() => { if (!abort.signal.aborted) {setListing('error')} })
    return () => abort.abort()
  }, [tree.scope, path])
  if (listing === 'error') {return <p role="alert">{t('files.listingFailed')}</p>}
  if (!listing) {return <p role="status">{t('common.loading')}</p>}
  const { entries } = listing
  const recent = tree.scope.kind === 'session' ? recentRows(listing.recent, tree.scope.id) : []
  if (!entries.length && !recent.length) {return <p role="status">{t('files.none')}</p>}
  return <>
    {recent.length > 0 && <div {...props(styles.recent)}>
      <h3 {...props(styles.recentHeading)}>{t('files.recent')}</h3>
      <ul {...props(styles.list)}>
        {recent.map(({ path: file, name, parent, source }) => <li key={file} {...props(styles.recentRow)}>
          <Button block variant="quiet" title={file} aria-label={file} style={[styles.file, styles.recentPath]} onClick={() => tree.open({ path: file })}>
            <span {...props(styles.name)}>{name}</span>
            {parent && <span {...props(styles.name, styles.parent)}>{parent}</span>}
          </Button>
          {source && <IconButton name="arrow-up-right" label={t('files.source', { title: source.title })} onClick={() => tree.selectSession(source.sessionId)} />}
        </li>)}
      </ul>
    </div>}
    <ul aria-label={path || t('files.project')} {...props(styles.list, !!path && styles.branch)}>{entries.map(({ name, kind }) => {
      const child = path ? `${path}/${name}` : name
      const folder = kind === 'folder'
      const expanded = tree.expanded.has(child)
      return <li key={child}>
        <Button block variant="quiet" title={child} aria-expanded={folder ? expanded : undefined} style={[styles.file, folder ? styles.folder : styles.leaf]} onClick={() => folder ? tree.toggle(child) : tree.open({ path: child })}>
          {folder && <><span {...props(styles.caret, expanded && styles.expanded)}><Icon name="chevron-down" /></span><Icon name="folder" /></>}
          <span {...props(styles.name)}>{name}</span>
        </Button>
        {folder && expanded && <Directory {...tree} path={child} />}
      </li>
    })}</ul>
  </>
}

function FileList(tree: TreeProps) {
  const { scope, open } = tree
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const files = useFileSearch(scope, query.trim() || null)
  return <>
    <TextInput label={t('files.search')} hideLabel placeholder={t('files.search')} autoFocus value={query} onChange={(event) => setQuery(event.target.value)} />
    <div {...props(styles.scroll)}>
      {!query.trim() ? <Directory path="" {...tree} /> : files === null ? <p role="status">{t('common.loading')}</p> : 'error' in files ? <p role="alert">{files.error}</p> : files.length === 0 ? <p role="status">{t('files.none')}</p> : (
        <ul aria-label={t('files.project')} {...props(styles.list)}>
          {files.map((file) => <li key={file}><Button block variant="quiet" title={file} style={styles.file} onClick={() => open({ path: file })}><span {...props(styles.name)}>{file}</span></Button></li>)}
        </ul>
      )}
    </div>
  </>
}

type Content = { html: string } | { src: string } | { text: string }
type PreviewRead = { revision: number; content?: Content; error?: string }

function failure(error: unknown, t: Translate, hasContent: boolean): string {
  const reason = error instanceof ApiError && error.status === 413 ? t('files.tooLarge')
    : error instanceof ApiError && error.status === 415 ? t('files.binary') : undefined
  if (!hasContent) {return reason ?? t('files.unavailable')}
  return reason ? `${reason} ${t('files.stale')}` : t('files.stale')
}

/** The right-hand column: the project's files, or one of them, read-only. */
export function FilePanel({ scope, session, selectSession, target, open, back, close, mobile, reference }: {
  scope: FileScope
  session: PreviewSession | undefined
  reference: ((path: string) => void) | undefined
  selectSession: (id: string) => void
  target: PreviewTarget | null
  open: (target: PreviewTarget) => void
  back: () => void
  close: () => void
  mobile: boolean
}) {
  const { t } = useI18n()
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  function toggle(path: string) {
    setExpanded((current) => {
      const next = new Set(current)
      if (!next.delete(path)) {next.add(path)}
      return next
    })
  }
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { if (target) {heading.current?.focus({ preventScroll: true })} }, [target])
  return <section aria-label={t('nav.files')} onKeyDown={(event) => { if (!mobile && event.key === 'Escape') {close()} }} {...props(styles.panel, !mobile && styles.edge)}>
    {target ? <FileView scope={scope} session={session} target={target} back={back} close={close} mobile={mobile} heading={heading} reference={reference} /> : <>
      {!mobile ? (
        <div {...props(styles.toolbar)}>
          <h2 {...props(page.heading, styles.leading)}>{t('nav.files')}</h2>
          <IconButton name="x" label={t('nav.closeFiles')} onClick={close} />
        </div>
      ) : null}
      <FileList scope={scope} selectSession={selectSession} open={open} expanded={expanded} toggle={toggle} />
    </>}
  </section>
}

function FileView({ scope, session, target, back, close, mobile, heading, reference }: {
  scope: FileScope
  session: PreviewSession | undefined
  reference: ((path: string) => void) | undefined
  target: PreviewTarget
  back: () => void
  close: () => void
  mobile: boolean
  heading: RefObject<HTMLHeadingElement | null>
}) {
  const { t } = useI18n()
  const [read, setRead] = useState<PreviewRead>()
  const [natural, setNatural] = useState(false)
  const label = 'path' in target ? target.path : target.label
  const nameStart = 'path' in target ? label.lastIndexOf('/') + 1 : 0
  const end = session ? session.base + session.messages.length : 0
  const [{ target: previous, end: from, revision }, setRequest] = useState({ target, end, revision: 0 })
  if (previous !== target) {
    setRequest({ target, end, revision: 0 })
    setRead(undefined)
    setNatural(false)
  } else if (from !== end) {
    const changed = session && 'path' in target && changedPreview(session, target.path, from)
    setRequest({ target, end, revision: changed ? revision + 1 : revision })
  }
  const refresh = () => setRequest(current => ({ ...current, revision: current.revision + 1 }))
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let url: string | undefined
    async function load(): Promise<Content> {
      if ('image' in target) {return { src: `data:${target.image.mimeType};base64,${target.image.data}` }}
      const preview = (path: string) => reader(scope).preview(scope.id, path, { signal })
      const blob = await preview(target.path)
      signal.throwIfAborted()
      if (blob.type === 'text/html') {return { html: await staticDocument(await blob.text(), preview, target.path, signal) }}
      if (blob.type.startsWith('text/')) {return { text: await blob.text() }}
      if (!isPreviewImage(blob.type)) {throw new Error(t('files.unsupported'))}
      url = URL.createObjectURL(blob)
      return { src: url }
    }
    void load().then((content) => { if (!signal.aborted) {setRead({ revision, content })} }).catch((error: unknown) => {
      if (!signal.aborted) {setRead(last => ({ revision, content: last?.content, error: failure(error, t, last?.content !== undefined) }))}
    })
    return () => { controller.abort(); if (url) {URL.revokeObjectURL(url)} }
  }, [scope, target, revision, t])
  const content = read?.content
  const pending = read?.revision !== revision
  const cite = 'path' in target && content ? (
    <Button variant="fill" disabled={!reference} onClick={() => reference?.(target.path)}>{t('files.reference')}</Button>
  ) : null
  return <>
    <div {...props(styles.toolbar)}>
      <Button variant="quiet" style={styles.leading} onClick={back}><Icon name="arrow-left" />{t('files.all')}</Button>
      {content && 'src' in content ? <Button variant="quiet" aria-pressed={natural} onClick={() => setNatural(!natural)}>1:1</Button> : null}
      {'path' in target ? <IconButton name="rotate-ccw" label={t('files.refresh')} onClick={refresh} /> : null}
      {!mobile ? <IconButton name="x" label={t('nav.closeFiles')} onClick={close} /> : null}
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
    {!content ? null : 'html' in content ?
      <iframe title={label} sandbox="" referrerPolicy="no-referrer" srcDoc={content.html} {...props(styles.frame)} /> :
      'text' in content ? <div tabIndex={0} role="group" aria-label={label} {...props(styles.scroll, focusRing.ring)}><pre {...props(styles.text)}>{content.text}</pre></div> :
      <div {...props(styles.scroll)}><img alt={label} src={content.src} onError={() => setRead({ revision, error: t('files.unavailable') })} {...props(styles.fit, natural && styles.natural)} /></div>}
    {pending && <span role="status">{t(content ? 'files.refreshing' : 'common.loading')}</span>}
    {mobile || cite ? <div {...props(styles.actions)}>
      {mobile && <Button style={styles.close} onClick={close}>{t('nav.closeFiles')}</Button>}
      {cite}
    </div> : null}
  </>
}
