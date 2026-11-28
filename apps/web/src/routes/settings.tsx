import { createFileRoute } from '@tanstack/react-router'
import { SettingsPage } from '../settings/settings-page'

export const Route = createFileRoute('/settings')({ component: SettingsPage })
