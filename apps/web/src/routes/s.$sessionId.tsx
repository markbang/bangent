import { createFileRoute } from '@tanstack/react-router'
import { ChatPage } from '../chat/chat-page'

export const Route = createFileRoute('/s/$sessionId')({
  head: () => ({ meta: [{ title: 'bangent' }] }),
  component: SessionPage,
})

function SessionPage() {
  const { sessionId } = Route.useParams()
  return <ChatPage sessionId={sessionId} />
}
