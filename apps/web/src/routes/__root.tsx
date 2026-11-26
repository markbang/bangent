import { color, type } from '@bangent/ui/tokens.stylex'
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
      { title: 'bangent' },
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
    backgroundColor: color.paper,
    color: color.ink,
    fontFamily: type.font,
    fontSize: type.bodySize,
    lineHeight: type.bodyLineHeight,
    WebkitFontSmoothing: 'antialiased',
  },
})

function RootDocument({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="light">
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
