import { isSessionPage } from '@bangent/sdk'
import { color, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { createRootRoute, HeadContent, Outlet, Scripts, useLocation, useRouterState } from '@tanstack/react-router'
import { createIsomorphicFn } from '@tanstack/react-start'
import { getCookie, getRequestHeader } from '@tanstack/react-start/server'
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { restoreThemeScript, subscribeTheme, syncThemeTabs } from '../appearance'
import appCss from '../app.css?url'
import { goToLogin } from '../api-fetch'
import { setupRequired, signedIn } from '../auth/auth-client'
import { defaultLocaleState, localeCookieName, LocaleProvider, resolveServerLocale, useI18n } from '../i18n/locale'
import type { LocaleState } from '../i18n/locale'
import { warn } from '../warn'
import { StylexDevRuntime } from '../stylex-dev-runtime'

const getInitialLocale = createIsomorphicFn()
  .server((): LocaleState => resolveServerLocale(getCookie(localeCookieName), getRequestHeader('accept-language')))
  .client((): LocaleState => defaultLocaleState)

export const Route = createRootRoute({
  loader: () => ({ initialLocale: getInitialLocale() }),
  head: () => ({
    meta: [
      { charSet: 'utf8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
      { title: 'bangent' },
      { name: 'theme-color', content: '' },
      { name: 'application-name', content: 'bangent' },
      { name: 'mobile-web-app-capable', content: 'yes' },
      { name: 'apple-mobile-web-app-capable', content: 'yes' },
      { name: 'apple-mobile-web-app-title', content: 'bangent' },
      { name: 'apple-mobile-web-app-status-bar-style', content: 'default' },
    ],
    links: [
      { rel: 'stylesheet', href: appCss },
      { rel: 'preload', as: 'font', href: '/assets/geist-1.9.2/Geist.woff2', type: 'font/woff2', crossOrigin: 'anonymous' },
      { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
      { rel: 'icon', href: '/favicon-32.png', sizes: '32x32', type: 'image/png' },
      { rel: 'icon', href: '/favicon-16.png', sizes: '16x16', type: 'image/png' },
      { rel: 'apple-touch-icon', href: '/apple-touch-icon.png', sizes: '180x180' },
      { rel: 'manifest', href: '/manifest.webmanifest' },
    ],
  }),
  shellComponent: RootDocument,
  component: AuthGate,
})

const openPages = new Set(['/login', '/setup'])

/**
 * The server answers an unauthenticated page with a redirect before any app HTML. Under Vite the pages come from Vite
 * instead, so in development the app renders nothing until the API confirms the session.
 */
function AuthGate() {
  const { pathname } = useLocation()
  const open = openPages.has(pathname) || isSessionPage(pathname)
  const [authenticated, setAuthenticated] = useState(false)
  const ready = !import.meta.env.DEV || open || authenticated
  useEffect(() => {
    if (ready) {return}
    let live = true
    void (async () => {
      if (await setupRequired()) {return window.location.replace('/setup')}
      if (await signedIn()) {return live && setAuthenticated(true)}
      if (live) {goToLogin()}
    })()
    return () => {
      live = false
    }
  }, [ready])
  return ready ? <Outlet /> : null
}

const styles = create({
  html: {
    backgroundColor: color.paper,
  },
  body: {
    margin: 0,
    backgroundColor: color.paper,
    color: color.ink,
    fontFamily: type.font,
    fontSize: type.bodySize,
    lineHeight: type.bodyLineHeight,
    WebkitFontSmoothing: 'antialiased',
  },
})

function useThemeColor() {
  useEffect(() => {
    const sync = () => {
      const paper = getComputedStyle(document.documentElement).getPropertyValue('--bangent-color-paper').trim()
      if (paper !== '') {document.querySelector('meta[name="theme-color"]')?.setAttribute('content', paper)}
    }
    sync()
    return subscribeTheme(sync)
  }, [])
}

function useServiceWorker() {
  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) {return}
    void navigator.serviceWorker.register('/sw.js').catch((error: unknown) => warn('Registering the service worker failed', error))
  }, [])
}

function RootDocumentShell({ children }: { children: ReactNode }) {
  const { locale } = useI18n()
  useEffect(syncThemeTabs, [])
  useThemeColor()
  useServiceWorker()
  return (
    <html lang={locale === 'zh' ? 'zh-CN' : 'en'} suppressHydrationWarning {...props(styles.html)}>
      <head>
        <meta name="color-scheme" content="light dark" />
        <script dangerouslySetInnerHTML={{ __html: restoreThemeScript }} />
        <HeadContent />
        {import.meta.env.DEV ? <link rel="stylesheet" href="/virtual:stylex.css" /> : null}
      </head>
      <body {...props(styles.body)}>
        {children}
        <StylexDevRuntime />
        <Scripts />
      </body>
    </html>
  )
}

function RootDocument({ children }: { children: ReactNode }) {
  const initialLocale = useRouterState({
    select: (state) => {
      const root = state.matches[0]
      return (root?.loaderData as { initialLocale?: LocaleState } | undefined)?.initialLocale
    },
  }) ?? defaultLocaleState
  return (
    <LocaleProvider initial={initialLocale}>
      <RootDocumentShell>{children}</RootDocumentShell>
    </LocaleProvider>
  )
}
