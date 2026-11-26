import * as stylex from '@stylexjs/stylex'
import { createRootRoute, HeadContent, Scripts } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import appCss from '../app.css?url'
import { StylexDevRuntime } from '../stylex-dev-runtime'

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'bangent · UI foundation' },
    ],
    links: [
      { rel: 'stylesheet', href: appCss },
      { rel: 'icon', href: 'data:,' },
    ],
  }),
  shellComponent: RootDocument,
})

const styles = stylex.create({
  body: {
    margin: 0,
    fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif',
    color: '#2b2621',
    backgroundColor: '#f5efe6',
  },
})

function RootDocument({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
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
