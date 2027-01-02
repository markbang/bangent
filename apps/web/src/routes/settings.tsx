import { createFileRoute } from '@tanstack/react-router'
import { SettingsPage } from '../settings/settings-page'
import { settingsLocation } from '../settings/sections'

export const Route = createFileRoute('/settings')({
  head: () => ({ meta: [{ title: 'Settings · bangent' }] }),
  validateSearch: settingsLocation,
  component: SettingsRoute,
})

function SettingsRoute() {
  const location = Route.useSearch()
  const navigate = Route.useNavigate()
  return <SettingsPage location={location} show={(next, drill) => void navigate({ search: next, replace: !drill })} />
}
