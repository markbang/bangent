import { createFileRoute } from '@tanstack/react-router'
import { useContext } from 'react'
import { ViewerContext } from '../auth/auth-client'
import { SharedSessionPage } from '../chat/shared-session-page'
import { MessageList } from '../chat/message-list'
import { HistoryMatchView } from '../chat/history-location'
import { ChatPage } from '../chat/chat-page'

export const Route = createFileRoute('/_chat/s/$sessionId')({
  head: () => ({ meta: [{ title: 'bangent' }, { name: 'robots', content: 'noindex, nofollow' }, { name: 'referrer', content: 'no-referrer' }] }),
  component: SessionPage,
})

function SessionPage() {
  const { sessionId } = Route.useParams()
  const viewer = useContext(ViewerContext)
  if (viewer?.kind !== 'owner') {return <SharedSessionPage key={sessionId} sessionId={sessionId} />}
  return <ChatPage sessionId={sessionId} readingOwner={viewer.readingScope} MessageList={MessageList} HistoryMatchView={HistoryMatchView} />
}
