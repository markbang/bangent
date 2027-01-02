import { useLocation, useNavigate, useRouter } from '@tanstack/react-router'
import type { SettingsLocation } from './sections'

declare module '@tanstack/react-router' {
  interface HistoryState {
    settingsPanel?: SettingsLocation
    settingsChild?: boolean
  }
}

/** In a chat the visible URL is /settings, but the original route stays mounted. Drafts,
 * attachments, the reading anchor and active runs never travel in URL or history state. */
export function useSettingsNavigation() {
  const navigate = useNavigate()
  const { history } = useRouter()
  const panel = useLocation({ select: location => location.state.settingsPanel })
  const child = useLocation({ select: location => location.state.settingsChild })
  function show(next: SettingsLocation, drill = false) {
    const replace = !!panel && !drill
    void navigate({
      to: '.', search: true, resetScroll: false, replace,
      state: { settingsPanel: next, settingsChild: drill || (replace && !!child) },
      mask: { to: '/settings', search: next, unmaskOnReload: true },
    })
  }
  return { panel, show, back: () => child ? history.back() : show({}), close: () => history.go(child ? -2 : -1) }
}
