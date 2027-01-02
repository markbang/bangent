import { createFileRoute, useRouter } from '@tanstack/react-router'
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
  // Warm the transcript on intent, not on every visit to an empty composer.
  const prepareTranscript = () => {
    void router.loadRouteChunk(router.routesById['/_chat/s/$sessionId'])
  }
  return <ChatPage project={project} prepareTranscript={prepareTranscript} />
}
