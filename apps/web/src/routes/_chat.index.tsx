import { createFileRoute, useRouter } from '@tanstack/react-router'
import { useEffect } from 'react'
import { signedIn } from '../auth/auth-client'
import { ChatPage } from '../chat/chat-page'

type SearchInput = { project?: unknown }

export const Route = createFileRoute('/_chat/')({
  validateSearch: (search: SearchInput): { project?: string } => {
    const { project } = search
    return typeof project === 'string' && project !== '' ? { project } : {}
  },
  head: () => ({ meta: [{ title: 'bangent' }] }),
  component: NewSessionPage,
})

function NewSessionPage() {
  const { project } = Route.useSearch()
  const router = useRouter()
  // Only the owner reaches this page: confirm that and fetch the session page's code now, so the first session opened from
  // here renders as soon as its transcript arrives.
  useEffect(() => {
    void signedIn().catch(() => {})
    void router.loadRouteChunk(router.routesById['/_chat/s/$sessionId'])
  }, [router])
  return <ChatPage project={project} />
}
