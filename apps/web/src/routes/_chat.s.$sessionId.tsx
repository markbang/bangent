import { createFileRoute } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { knownOwner, ownerReadingScope, signedIn } from '../auth/auth-client'
import { SharedSessionPage } from '../chat/shared-session-page'
import { ChatPage } from '../chat/chat-page'
import { readEarly } from '../chat/early-snapshot'

export const Route = createFileRoute('/_chat/s/$sessionId')({
  head: () => ({ meta: [{ title: 'bangent' }, { name: 'robots', content: 'noindex, nofollow' }, { name: 'referrer', content: 'no-referrer' }] }),
  component: SessionPage,
})

function SessionPage() {
  const { sessionId } = Route.useParams()
  const [viewer, setViewer] = useState<'owner' | 'guest' | undefined>(() => (knownOwner() ? 'owner' : undefined))
  useEffect(() => {
    if (knownOwner()) {return}
    readEarly(sessionId)
    let mounted = true
    void signedIn().then((owner) => { if (mounted) {setViewer(owner ? 'owner' : 'guest')} }, () => { if (mounted) {setViewer('guest')} })
    return () => { mounted = false }
  }, [sessionId])
  if (!viewer) {return null}
  return viewer === 'owner' ? <ChatPage sessionId={sessionId} readingOwner={ownerReadingScope()} /> : <SharedSessionPage key={sessionId} sessionId={sessionId} />
}
