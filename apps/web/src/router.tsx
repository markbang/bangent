import { createRouter } from '@tanstack/react-router'
import { routeTree } from './routeTree.gen'

export function getRouter() {
  // A chat pane owns its own scroll: a session opens at its newest message, which a restored position would undo.
  return createRouter({ routeTree, scrollRestoration: ({ location }) => !location.pathname.startsWith('/s/') })
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>
  }
}
