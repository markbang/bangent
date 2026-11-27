import { createFileRoute } from '@tanstack/react-router'
import { ChatPage } from '../chat/chat-page'

export const Route = createFileRoute('/s/$sessionId')({ component: SessionPage })

function SessionPage() {
  const { sessionId } = Route.useParams()
  return <ChatPage sessionId={sessionId} />
}
