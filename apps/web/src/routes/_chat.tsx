import { Outlet, createFileRoute } from '@tanstack/react-router'
import { DeletedSessionProvider } from '../chat/deleted-session'
import { SessionListProvider } from '../chat/session-list-provider'
import { SubmissionsProvider } from '../chat/use-submissions'

export const Route = createFileRoute('/_chat')({
  component: ChatLayout,
})

/** The chat shell outlives every switch between the new-session page and a session. */
function ChatLayout() {
  return (
    <SessionListProvider>
      <SubmissionsProvider>
        <DeletedSessionProvider>
          <Outlet />
        </DeletedSessionProvider>
      </SubmissionsProvider>
    </SessionListProvider>
  )
}
