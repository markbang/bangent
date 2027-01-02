import type { DirectoryList } from '@bangent/sdk'
import { Button, Icon, IconButton, SegmentedControl, TextInput } from '@bangent/ui'
import { border, breakpoint, color, pointer, radius, size, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n/locale'
import { recentRows } from './recent-edits'
import { reader, useFileSearch } from './use-file-search'
import type { FileScope } from './use-file-search'

const styles = create({
  scroll: { minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', flexGrow: 1 },
  list: { margin: 0, padding: 0, listStyle: 'none', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)' },
  branch: {
    marginInlineStart: `clamp(0%, 100% - 10rem, ${space.md})`,
    borderInlineStartWidth: border.hairline, borderInlineStartColor: color.hairline, borderInlineStartStyle: 'solid',
  },
  file: {
    minHeight: { default: size.control, [breakpoint.stack]: space.x3l, [pointer.coarse]: size.touchTarget },
    paddingInline: space.sm, gap: space.sm, fontWeight: 'normal', color: color.ink,
    outlineOffset: `calc(-1 * ${border.rule})`,
  },
  leaf: { paddingInlineStart: space.x2l },
  current: { backgroundColor: color.surfacePressed, fontWeight: type.controlWeight },
  heading: { margin: 0, paddingInline: space.sm, paddingBlock: space.sm, color: color.ink3, fontSize: type.captionSize, lineHeight: type.captionLineHeight, fontWeight: type.controlWeight },
  recentRow: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', alignItems: 'center' },
  name: { minWidth: 0, flexGrow: 1, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
  parent: { display: 'block', color: color.ink3, fontSize: type.captionSize, lineHeight: type.captionLineHeight, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' },
  search: { position: 'relative', marginBlock: space.xs },
  input: { paddingInlineStart: size.control },
  lens: { position: 'absolute', insetInlineStart: space.md, insetBlock: 0, display: 'flex', alignItems: 'center', pointerEvents: 'none' },
  tabs: { backgroundColor: color.surface2, borderRadius: radius.lg },
  caret: { display: 'inline-flex', flexShrink: 0, transform: 'rotate(-90deg)' },
  expanded: { transform: 'none' },
})

export function fileIcon(path: string) {
  if (/\.(png|jpe?g|webp|gif)$/i.test(path)) {return 'image'}
  return /\.(tsx?|jsx?|py|css|go|html?|rs|json|sh|c|cpp|java|rb|toml|yaml)$/i.test(path) ? 'file-code' : 'file'
}

function useDirectory(scope: FileScope, path: string) {
  const [listing, setListing] = useState<DirectoryList | 'error' | null>(null)
  useEffect(() => {
    const abort = new AbortController()
    const options = { signal: abort.signal }
    const files = reader(scope)
    const request = path ? files.directory(scope.id, path, options).then(entries => ({ entries })) : files.rootDirectory(scope.id, options)
    request.then(result => {
      if (!abort.signal.aborted) {setListing(result)}
    }).catch(() => { if (!abort.signal.aborted) {setListing('error')} })
    return () => abort.abort()
  }, [scope, path])
  return listing
}

type BrowserProps = {
  scope: FileScope
  mobile: boolean
  current: string | undefined
  open: (path: string) => void
}

type TreeProps = BrowserProps & { path: string; expanded: ReadonlySet<string>; toggle: (path: string) => void }

function Folder(tree: TreeProps) {
  const listing = useDirectory(tree.scope, tree.path)
  return <Directory {...tree} listing={listing} />
}

function Directory({ listing, ...tree }: TreeProps & { listing: ReturnType<typeof useDirectory> }) {
  const { t } = useI18n()
  const { path, mobile } = tree
  if (listing === 'error') {return <p role="alert">{t('files.listingFailed')}</p>}
  if (!listing) {return <p role="status">{t('common.loading')}</p>}
  if (!listing.entries.length) {return <p role="status">{t('files.none')}</p>}
  return <ul aria-label={mobile || !path ? t('files.project') : path} {...props(styles.list, !!path && !mobile && styles.branch)}>
    {listing.entries.map(({ name, kind }) => {
      const child = path ? `${path}/${name}` : name
      const folder = kind === 'folder'
      const expanded = tree.expanded.has(child)
      return <li key={child}>
        <Button block variant="quiet" title={child} aria-expanded={folder && !mobile ? expanded : undefined}
          aria-current={tree.current === child || undefined} style={[styles.file, !mobile && !folder && styles.leaf, tree.current === child && styles.current]}
          onClick={() => folder ? tree.toggle(child) : tree.open(child)}>
          {folder && !mobile && <span {...props(styles.caret, expanded && styles.expanded)}><Icon name="chevron-down" /></span>}
          <Icon name={folder ? 'folder' : fileIcon(name)} />
          <span {...props(styles.name)}>{name}</span>
          {folder && mobile && <Icon name="chevron-right" />}
        </Button>
        {folder && expanded && !mobile && <Folder {...tree} path={child} />}
      </li>
    })}
  </ul>
}

/** Keep the list mounted behind quick preview: the query, directory and exact scroll position belong to the browser. */
export function FileBrowser({ scope, current, mobile, open, selectSession, visible }: BrowserProps & {
  selectSession: (id: string) => void
  visible: boolean
}) {
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const [mode, setMode] = useState<string>()
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const [path, setPath] = useState('')
  const listing = useDirectory(scope, '')
  const recent = listing && listing !== 'error' && scope.kind === 'session' ? recentRows(listing.recent, scope.id) : []
  const view = mode ?? (recent.some(item => !item.source) ? 'recent' : 'project')
  const needle = query.trim()
  const files = useFileSearch(scope, needle || null)
  const input = useRef<HTMLInputElement>(null)
  const selected = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (!visible) {return}
    if (selected.current?.isConnected) {selected.current.focus({ preventScroll: true })}
    else if (!mobile) {input.current?.focus({ preventScroll: true })}
  }, [visible, mobile])
  function choose(file: string) {
    selected.current = document.activeElement?.closest<HTMLElement>('button') ?? null
    open(file)
  }
  function toggle(folder: string) {
    if (mobile) {setPath(folder); return}
    setExpanded(previous => {
      const next = new Set(previous)
      if (!next.delete(folder)) {next.add(folder)}
      return next
    })
  }
  const tree = { scope, current, mobile, open: choose, path: mobile ? path : '', expanded, toggle }
  const row = (file: string) => {
    const slash = file.lastIndexOf('/')
    return <Button block variant="quiet" title={file} aria-label={file} aria-current={current === file || undefined}
      style={[styles.file, current === file && styles.current]} onClick={() => choose(file)}>
      <Icon name={fileIcon(file)} />
      <span {...props(styles.name)}>{file.slice(slash + 1)}{slash >= 0 && <span {...props(styles.parent)}>{file.slice(0, slash)}</span>}</span>
    </Button>
  }
  return <>
    {recent.length > 0 && <SegmentedControl labelledBy="file-browser-title" style={styles.tabs} wrap value={view}
      options={[{ value: 'recent', label: t('files.recent') }, { value: 'project', label: t('files.project') }]}
      onChange={next => {setMode(next); setQuery('')}} />}
    <div {...props(styles.search)}>
      <TextInput inputRef={input} label={t('files.search')} hideLabel placeholder={t('files.search')} value={query}
        style={styles.input} onChange={event => setQuery(event.target.value)} onKeyDown={event => {
          if (event.key === 'Escape' && query) {event.stopPropagation(); setQuery('')}
        }} />
      <span {...props(styles.lens)}><Icon name="search" /></span>
    </div>
    {needle ? <div {...props(styles.scroll)}>
      {files === null ? <p role="status">{t('common.loading')}</p> : 'error' in files ? <p role="alert">{files.error}</p> : !files.length ? <p role="status">{t('files.none')}</p> :
        <ul aria-label={t('files.project')} {...props(styles.list)}>{files.map(file => <li key={file}>{row(file)}</li>)}</ul>}
    </div> : view === 'recent' ? <div {...props(styles.scroll)}>
      {[false, true].map(other => {
        const rows = recent.filter(item => !!item.source === other)
        return rows.length ? <div key={String(other)}>
          <h3 {...props(styles.heading)}>{t(other ? 'files.other' : 'files.current')}</h3>
          <ul {...props(styles.list)}>{rows.map(({ path: file, source }) => <li key={file} {...props(styles.recentRow)}>
            {row(file)}
            {source && <IconButton name="arrow-up-right" label={t('files.source', { title: source.title })} onClick={() => selectSession(source.sessionId)} />}
          </li>)}</ul>
        </div> : null
      })}
    </div> : <div key={path} {...props(styles.scroll)}>
      {mobile && path ? <>
        <Button block variant="quiet" aria-label={t('files.up')} style={styles.file} onClick={() => setPath(path.split('/').slice(0, -1).join('/'))}>
          <Icon name="arrow-left" /><span {...props(styles.name)}>{path}</span>
        </Button>
        <Folder {...tree} />
      </> : <Directory {...tree} listing={listing} />}
    </div>}
  </>
}
