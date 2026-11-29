import { color, type } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'
import { createRootRoute, HeadContent, Outlet, Scripts, useLocation } from '@tanstack/react-router'
import { useEffect, useState, type ReactNode } from 'react'
import { restoreThemeScript, syncThemeTabs } from '../appearance'
import appCss from '../app.css?url'
import { goToLogin } from '../api-fetch'
import { setupRequired, signedIn } from '../auth/auth-client'
import { StylexDevRuntime } from '../stylex-dev-runtime'

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'bangent' },
    ],
    links: [
      { rel: 'stylesheet', href: appCss },
      { rel: 'icon', href: 'data:,' },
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
  const [ready, setReady] = useState(!import.meta.env.DEV || openPages.has(pathname))
  useEffect(() => {
    if (ready) return
    let live = true
    void (async () => {
      if (await setupRequired()) return window.location.replace('/setup')
      if (await signedIn()) return live && setReady(true)
      goToLogin()
    })()
    return () => {
      live = false
    }
  }, [ready])
  return ready ? <Outlet /> : null
}

const styles = stylex.create({
  body: {
    margin: 0,
    backgroundColor: color.paper,
    color: color.ink,
    fontFamily: type.font,
    fontSizeAdjust: 'from-font',
    fontSize: type.bodySize,
    lineHeight: type.bodyLineHeight,
    WebkitFontSmoothing: 'antialiased',
  },
})

function RootDocument({ children }: { children: ReactNode }) {
  useEffect(syncThemeTabs, [])
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta name="color-scheme" content="light dark" />
        <script dangerouslySetInnerHTML={{ __html: restoreThemeScript }} />
        <HeadContent />
        {import.meta.env.DEV ? <link rel="stylesheet" href="/virtual:stylex.css" /> : null}
      </head>
      <body {...stylex.props(styles.body)}>
        {children}
        <StylexDevRuntime />
        <Scripts />
      </body>
    </html>
  )
}
