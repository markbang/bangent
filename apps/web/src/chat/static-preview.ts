import { previewFileLimit, previewType } from '@bangent/sdk'
import { api } from '../api'

const raster = /^image\/(?:png|jpeg|webp|gif)$/
export const isPreviewImage = (mime: string) => raster.test(mime)
const elements = new Set('html head body main section article header footer nav aside div span p br hr h1 h2 h3 h4 h5 h6 ul ol li dl dt dd pre code blockquote em strong b i u small sub sup s mark time address figure figcaption table thead tbody tfoot tr th td caption col colgroup a img style link title details summary button label input textarea select option form'.split(' '))
const attrs = new Set('class id style lang dir title alt width height colspan rowspan role type value placeholder checked selected disabled open name'.split(' '))

/** Resolve only relative, project-local dependencies; do not turn an external URL into a server read. */
function relativeAsset(base: string, ref: string) {
  if (!ref || /^[\s/\\#?]|^[a-z][\w+.-]*:/i.test(ref) || ref.includes('\\')) {return}
  const parts = base.split('/').slice(0, -1)
  try {
    for (const raw of ref.split(/[?#]/, 1)[0].split('/')) {
      const part = decodeURIComponent(raw)
      if (part.includes('/')) {return}
      if (part === '..') { if (!parts.pop()) {return} }
      else if (part && part !== '.') {parts.push(part)}
    }
  } catch { return }
  return parts.join('/')
}

function isElement(node: Node): node is Element {
  return node.nodeType === Node.ELEMENT_NODE
}

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('Cannot read image.'))
    reader.readAsDataURL(blob)
  })
}

/** Parse in an inert template (no image loads), then serialize *only* static markup. The opaque sandbox gets no server URLs or credentials. */
export async function staticDocument(html: string, session: string, path: string, signal: AbortSignal) {
  if (html.length > 2_000_000) {throw new Error('Page too large to preview.')}
  const input = document.createElement('template')
  input.innerHTML = html
  const doc = input.content.ownerDocument
  const output = doc.createElement('div')
  type Asset = { file: string; blob: Blob }
  const cache = new Map<string, Asset | null>()
  let bytes = 0
  let reads = 0
  let expanded = 0
  async function asset(base: string, ref: string, css = false) {
    const file = relativeAsset(base, ref)
    const mime = file && previewType(file)
    if (!file || !mime || !(css ? mime === 'text/css' : raster.test(mime))) {return}
    if (!cache.has(file)) {
      if (++reads > 64 || bytes >= previewFileLimit * 2) {return}
      cache.set(file, null)
      try {
        const blob = await api.sessions.preview(session, file, { signal })
        bytes += blob.size
        if (bytes <= previewFileLimit * 2 && blob.type === mime) {cache.set(file, { file, blob })}
      } catch { signal.throwIfAborted() }
    }
    const found = cache.get(file)
    if (found) {
      expanded += found.blob.size
      if (expanded > previewFileLimit * 3) {throw new Error('Page too large to preview.')}
      return found
    }
  }
  async function cssText(text: string, base: string) {
    if (text.length > 2_000_000) {throw new Error('Stylesheet too large to preview.')}
    let result = '', last = 0
    let refs = 0
    for (const hit of text.matchAll(/url\(\s*(['"]?)([^'"()]+?)\1\s*\)/gi)) {
      signal.throwIfAborted()
      if (++refs > 1024) {throw new Error('Too many stylesheet references.')}
      const image = await asset(base, hit[2])
      result += text.slice(last, hit.index) + (image ? `url("${await dataUrl(image.blob)}")` : hit[0])
      last = hit.index + hit[0].length
    }
    return (result + text.slice(last)).replaceAll('<', String.raw`\3c `)
  }
  let nodes = 0
  async function copy(node: Node, parent: Element) {
    signal.throwIfAborted()
    if (++nodes > 50_000) {throw new Error('Page too complex to preview.')}
    if (node.nodeType === Node.TEXT_NODE) { parent.append(doc.createTextNode(node.textContent ?? '')); return }
    if (!isElement(node)) {return}
    const source = node
    const tag = source.localName
    if (source.namespaceURI !== 'http://www.w3.org/1999/xhtml') {return}
    // Keep static children of custom layout wrappers, without registering or instantiating the element.
    if (!elements.has(tag)) {
      if (tag.includes('-')) {
        for (const child of source.childNodes) {await copy(child, parent)}
      }
      return
    }
    if (tag === 'link') {
      if (!source.getAttribute('rel')?.toLowerCase().split(/\s+/).includes('stylesheet')) {return}
      const sheet = await asset(path, source.getAttribute('href') ?? '', true)
      if (sheet) {
        const style = doc.createElement('style')
        style.textContent = await cssText(await sheet.blob.text(), sheet.file)
        parent.append(style)
      }
      return
    }
    const el = doc.createElement(tag)
    for (const { name, value } of source.attributes) {
      if (attrs.has(name) || name.startsWith('aria-') || name.startsWith('data-')) {el.setAttribute(name, name === 'style' ? await cssText(value, path) : value)}
    }
    parent.append(el)
    if (tag === 'img') {
      const src = source.getAttribute('src') ?? ''
      if (/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(src)) {el.setAttribute('src', src)}
      else {
        const image = await asset(path, src)
        if (image) {el.setAttribute('src', await dataUrl(image.blob))}
      }
    } else if (tag === 'style') {el.textContent = await cssText(source.textContent ?? '', path)}
    else {
      for (const child of source.childNodes) {await copy(child, el)}
    }
  }
  for (const node of input.content.childNodes) {await copy(node, output)}
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'"><meta name="viewport" content="width=device-width, initial-scale=1">${output.innerHTML}`
}
