import { createFileRoute } from '@tanstack/react-router'
import { useContext } from 'react'
import { ViewerContext } from '../auth/auth-client'
import { SharedSessionPage } from '../chat/shared-session-page'
import { ChatPage } from '../chat/chat-page'

export const Route = createFileRoute('/_chat/s/$sessionId')({
  head: () => ({ meta: [{ title: 'bangent' }, { name: 'robots', content: 'noindex, nofollow' }, { name: 'referrer', content: 'no-referrer' }] }),
  component: SessionPage,
})

function SessionPage() {
  const { sessionId } = Route.useParams()
  const viewer = useContext(ViewerContext)
  return viewer?.kind === 'owner' ? <ChatPage sessionId={sessionId} readingOwner={viewer.readingScope} /> : <SharedSessionPage key={sessionId} sessionId={sessionId} />
}
