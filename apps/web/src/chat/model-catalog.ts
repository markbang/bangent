import { defaultModel, type SettingsView } from '@bangent/sdk'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import { modelItems } from './composer-model'

export function useModelCatalog(selection: string) {
  const [view, setView] = useState<SettingsView | null>()
  const pending = useRef<AbortController | null>(null)
  const refresh = useCallback(() => {
    pending.current?.abort()
    const request = new AbortController()
    pending.current = request
    void api.settings.get({ signal: request.signal }).then(
      (next) => { if (!request.signal.aborted) setView(next) },
      () => { if (!request.signal.aborted) setView(null) },
    )
  }, [])
  useEffect(() => {
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      pending.current?.abort()
      window.removeEventListener('focus', refresh)
    }
  }, [refresh])
  const choices = useMemo(() => modelItems(view ?? undefined, selection), [view, selection])
  if (view === undefined) return { choices, refresh, label: 'Model', emptyText: 'Loading models…' }
  if (view === null) return { choices, refresh, label: 'Models unavailable', emptyText: 'Could not load models. Reopen to retry.' }
  let label = view.model ?? (view.provider === 'fake' ? 'Fake' : 'No model')
  if (selection !== defaultModel && view.provider === 'pi') {
    label = choices.some((choice) => choice.checked) ? selection : `Unavailable: ${selection}`
  }
  return { choices, refresh, label, emptyText: 'No models configured' }
}
