import { ApiError, previewType, type ImageContent } from '@bangent/sdk'
import { Button, IconButton } from '@bangent/ui'
import { border, color, space, type } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { api } from '../api'
import { isPreviewImage, staticDocument } from './static-preview'

export type PreviewTarget = { path: string } | { image: ImageContent; label: string }
export const PreviewContext = createContext<{ cwd: string; open: (target: PreviewTarget) => void } | null>(null)
const styles = stylex.create({
  link: { paddingInline: space.xs, color: color.iris, fontFamily: type.monoFont, fontSize: type.monoSize, whiteSpace: 'normal', overflowWrap: 'anywhere', textAlign: 'start' },
  panel: { minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', flexGrow: 1, gap: space.sm, overflow: 'hidden' },
  edge: { padding: space.lg, borderInlineStartWidth: border.hairline, borderInlineStartColor: color.hairline, borderInlineStartStyle: 'solid' },
  toolbar: { display: 'flex', gap: space.sm, alignItems: 'center' },
  path: { flexGrow: 1, margin: 0, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', fontFamily: type.monoFont, fontSize: type.monoSize },
  frame: { flexGrow: 1, minHeight: 0, width: '100%', borderWidth: 0, backgroundColor: color.surface },
  scroll: { flexGrow: 1, minHeight: 0, overflow: 'auto' },
  fit: { display: 'block', maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' },
  natural: { maxWidth: 'none', maxHeight: 'none' },
})

export function FileLink({ path, children }: { path: string; children?: ReactNode }) {
  const preview = useContext(PreviewContext)
  if (!preview) return <>{children ?? path}</>
  const base = preview.cwd + '/'
  const relative = path.startsWith(base) ? path.slice(base.length) : path.replace(/^\.\//, '')
  const mime = previewType(relative)
  if (!mime || mime === 'text/css') return <>{children ?? path}</>
  return <Button variant="quiet" style={styles.link} onClick={() => preview.open({ path: relative })}>{children ?? path}</Button>
}

export function ImageLink({ image, label }: { image: ImageContent; label: string }) {
  const preview = useContext(PreviewContext)
  return preview && isPreviewImage(image.mimeType) ? <Button variant="quiet" style={styles.link} onClick={() => preview.open({ image, label })}>{label}</Button> : null
}

type Content = { html: string } | { src: string } | { error: string }
export function FilePreview({ session, target, close, mobile }: { session: string; target: PreviewTarget; close: () => void; mobile: boolean }) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { if (!mobile) heading.current?.focus({ preventScroll: true }) }, [target, mobile])
  const [content, setContent] = useState<Content | null>(null)
  const [revision, setRevision] = useState(0)
  const [natural, setNatural] = useState(false)
  const label = 'path' in target ? target.path : target.label
  useEffect(() => {
    setContent(null)
    setNatural(false)
    const controller = new AbortController()
    const { signal } = controller
    let url: string | undefined
    async function load(): Promise<Content> {
      if ('image' in target) return { src: `data:${target.image.mimeType};base64,${target.image.data}` }
      const blob = await api.sessions.preview(session, target.path, { signal })
      signal.throwIfAborted()
      if (blob.type === 'text/html') return { html: await staticDocument(await blob.text(), session, target.path, signal) }
      if (!isPreviewImage(blob.type)) throw new Error('Unsupported preview.')
      url = URL.createObjectURL(blob)
      return { src: url }
    }
    void load().then((result) => { if (!signal.aborted) setContent(result) }).catch((error: unknown) => {
      if (!signal.aborted) setContent({ error: error instanceof ApiError && error.status === 413 ? 'File too large to preview.' : 'Preview unavailable.' })
    })
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url) }
  }, [session, target, revision])
  return <section aria-label="File preview" onKeyDown={(event) => { if (!mobile && event.key === 'Escape') close() }} {...stylex.props(styles.panel, !mobile && styles.edge)}>
    <div {...stylex.props(styles.toolbar)}>
      <h2 ref={heading} tabIndex={-1} title={label} {...stylex.props(styles.path)}>{label}</h2>
      {content && 'src' in content ? <Button variant="quiet" aria-pressed={natural} onClick={() => setNatural(!natural)}>1:1</Button> : null}
      {'path' in target ? <IconButton name="rotate-ccw" label="Refresh preview" onClick={() => setRevision((r) => r + 1)} /> : null}
      {!mobile ? <IconButton name="x" label="Close preview" onClick={close} /> : null}
    </div>
    {!content ? <p role="status">Loading…</p> : 'error' in content ? <p role="alert">{content.error}</p> : 'html' in content ?
      <iframe title={label} sandbox="" referrerPolicy="no-referrer" srcDoc={content.html} {...stylex.props(styles.frame)} /> :
      <div {...stylex.props(styles.scroll)}><img alt={label} src={content.src} onError={() => setContent({ error: 'Preview unavailable.' })} {...stylex.props(styles.fit, natural && styles.natural)} /></div>}
  </section>
}
