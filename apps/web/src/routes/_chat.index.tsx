import { createFileRoute } from '@tanstack/react-router'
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
  return <ChatPage project={project} />
}
