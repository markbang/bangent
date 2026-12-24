import { RecoveryDialog } from '@bangent/ui/recovery'
import { breakpoint, color, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { createRootRoute, HeadContent, Outlet, Scripts, useLocation, useRouter, useRouterState } from '@tanstack/react-router'
import { createIsomorphicFn } from '@tanstack/react-start'
import { getCookie, getRequestHeader } from '@tanstack/react-start/server'
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { loginRequired } from '../api-fetch'
import { restoreThemeScript, subscribeTheme, syncThemeTabs } from '../appearance'
import appCss from '../app.css?url'
import { ViewerContext } from '../auth/auth-client'
import type { Viewer } from '../auth/auth-client'
import { SignOutPage } from '../auth/auth-page'
import { useSignOutState } from '../auth/sign-out'
import { protectWorkspace } from '../auth/workspace'
import { BrandMark } from '../brand-mark'
import { page } from '../page-styles'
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

function AuthGate() {
  const { history } = useRouter()
  const { pathname } = useLocation()
  const open = openPages.has(pathname)
  const { t } = useI18n()
  const reconnecting = useEffectEvent(() => t('shared.reconnecting'))
  const [viewer, setViewer] = useState<Viewer | 'retired'>()
  const leaving = useSignOutState()
  const recovery = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    if (!open && !leaving) {return protectWorkspace(history, next => setViewer(next ?? 'retired'), reconnecting(), recovery.current)}
  }, [open, history, leaving])
  if (leaving) {return <SignOutPage state={leaving} />}
  if (open) {return <Outlet />}
  if (viewer === 'retired') {return null}
  if (viewer?.kind === 'guest' && pathname === '/') {
    return <main {...props(page.column, page.document)}><a href="/login" {...props(page.link)}>{t('shared.signIn')}</a></main>
  }
  // Only the initial document can show these inert, data-free pages before verification.
  const appearance = pathname === '/settings' || pathname === '/theme'
  if (viewer?.kind === 'guest' && appearance) {return null}
  return <>
    {viewer?.kind === 'owner' ? <div data-testid="workspace-frame" {...props(styles.brand)}><BrandMark />bangent</div> : null}
    <RecoveryDialog ref={recovery} message={t('auth.checkConnection')} retryLabel={t('common.retry')}
      onRetry={() => window.dispatchEvent(new Event(loginRequired))} />
    {viewer || appearance ? <ViewerContext.Provider value={viewer}><Outlet /></ViewerContext.Provider> : null}
  </>
}

const styles = create({
  html: {
    backgroundColor: color.paper,
  },
  brand: {
    position: 'fixed',
    insetBlockStart: `calc(${space.xl} + env(safe-area-inset-top))`,
    insetInlineStart: { default: `calc(${space.xl} + env(safe-area-inset-left))`, [breakpoint.stack]: `calc(${space.lg} + env(safe-area-inset-left))` },
    display: { default: 'none', ':is([data-workspace-paused] *)': 'flex' },
    visibility: 'visible',
    alignItems: 'center',
    gap: space.md,
    fontSize: type.headingSize,
    lineHeight: type.headingLineHeight,
    letterSpacing: type.headingTracking,
    fontWeight: type.headingWeight,
    zIndex: 1,
  },
  body: {
    visibility: { default: null, ':is([inert])': 'hidden' },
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
