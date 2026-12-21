import { props } from '@stylexjs/stylex'
import { defaultParseSearch } from '@tanstack/react-router'
import start from '@tanstack/react-start/server-entry'
import { renderToStaticMarkup } from 'react-dom/server'
import appCss from './app.css?url'
import { BrandMark } from './brand-mark'
import { localeCookieName, resolveServerLocale } from './i18n/locale'
import { translate } from './i18n/translate'
import { page } from './page-styles'

// Only a fresh, unmarked navigation can carry this root query. Otherwise the link works even without script.
const chooseLogin = `try {
  const timing = performance.getEntriesByType('navigation')[0]
  const activation = window.navigation?.activation
  if (timing?.redirectCount === 0 && activation?.entry?.url === location.href && !document.prerendering) {
    if (timing.type === 'back_forward' && activation.navigationType === 'traverse' && 'privateVisit' in (history.state ?? {})) {
      location.replace('/login')
    } else if (timing.type === 'navigate' && document.prerendering === false &&
      (activation.navigationType === 'push' || activation.navigationType === 'replace') && history.state === null) {
      location.replace('/login?next=' + encodeURIComponent('/' + location.search))
    }
  }
} catch {}`

function projectEntry(request: Request, search: string): Response | undefined {
  const destination = request.headers.get('sec-fetch-dest')
  const mode = request.headers.get('sec-fetch-mode')
  if ((destination && destination !== 'document') || (mode && mode !== 'navigate')) {return undefined}
  const query = defaultParseSearch(search)
  const project = 'project' in query ? query.project : undefined
  if (typeof project !== 'string' || !project.trim() || project.length > 80 || project.includes('/') || project.includes('\\') ||
    (project.startsWith('.') && project !== '.') || Array.from(project).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) {return undefined}
  const preference = new Bun.CookieMap(request.headers.get('cookie') ?? '').get(localeCookieName) ?? undefined
  const { locale } = resolveServerLocale(preference, request.headers.get('accept-language') ?? undefined)
  const signIn = translate(locale, 'auth.signIn')
  const html = renderToStaticMarkup(
    <html lang={locale === 'zh' ? 'zh-CN' : 'en'}>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        <title>{`${signIn} · bangent`}</title>
        <script dangerouslySetInnerHTML={{ __html: chooseLogin }} />
        <link rel="stylesheet" href={appCss} />
        <link rel="icon" href="/favicon-32.png" sizes="32x32" type="image/png" />
      </head>
      <body {...props(page.entry)}>
        <main {...props(page.column, page.document)}>
          <a href="/login" {...props(page.link, page.entryLink)}><BrandMark />{signIn}</a>
        </main>
      </body>
    </html>,
  )
  const hash = new Bun.CryptoHasher('sha256').update(chooseLogin).digest('base64')
  return new Response(`<!doctype html>${html}`, { headers: {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'private, no-cache',
    'referrer-policy': 'no-referrer',
    'content-security-policy': `default-src 'none'; script-src 'sha256-${hash}'; style-src 'self'; font-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`,
  } })
}

export default { ...start, projectEntry }
