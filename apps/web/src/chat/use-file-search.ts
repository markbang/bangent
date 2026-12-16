import { ApiError } from '@bangent/sdk'
import { useEffect, useMemo, useState } from 'react'
import { api } from '../api'
import { useI18n } from '../i18n/locale'

export type FileScope = { kind: 'session' | 'project'; id: string }
export const reader = (scope: FileScope) => scope.kind === 'session' ? api.sessions : api.projectFiles

const fileQueryDelayMs = 150
type Result = ReadonlyArray<string> | { error: string }

/** A bare @ searches for ''. Null closes the search. Never show the previous list during debounce. */
export function useFileSearch(scope: FileScope | undefined, query: string | null): Result | null {
  const { t } = useI18n()
  const request = useMemo(() => scope && query !== null ? { scope, query } : null, [scope, query])
  const [result, setResult] = useState<{ request: typeof request; value: Result }>()
  useEffect(() => {
    if (!request) {return}
    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(() => {
      reader(request.scope).files(request.scope.id, request.query, { signal })
        .then((value) => { if (!signal.aborted) {setResult({ request, value })} })
        .catch((error: unknown) => {
          if (!signal.aborted) {setResult({ request, value: { error: error instanceof ApiError ? error.message : t('files.listingFailed') } })}
        })
    }, fileQueryDelayMs)
    return () => { clearTimeout(timer); controller.abort() }
  }, [request, t])
  if (!request) {return []}
  return result?.request === request ? result.value : null
}
