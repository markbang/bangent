import { modelKey } from '@bangent/sdk';
import type { CatalogModel, ModelRef } from '@bangent/sdk';
import { useMemo } from 'react'
import { modelOptionLabel, modelOptions } from './composer-model'

const labels = {
  en: {
    list: 'Models', choose: 'Choose model', search: 'Search models', noMatch: 'No matching models',
    empty: 'No models configured', loading: 'Loading models…', retry: 'Could not load models. Reopen to retry.',
    none: 'No model', missing: 'Unavailable', context: 'Context',
  },
}

/**
 * The session's model and the models Pi offers, as the composer's picker shows them. `catalog` is undefined while Pi is
 * asked and null when asking failed.
 */
export function useModelCatalog(catalog: ReadonlyArray<CatalogModel> | null | undefined, current: ModelRef | undefined) {
  const lang = 'en' as const
  const copy = labels.en
  const { choices, scope } = useMemo(() => modelOptions(catalog ?? [], lang), [catalog])
  const value = current ? modelKey(current) : undefined
  const option = choices.find((choice) => choice.value === value)
  const label = !current ? copy.none : option ? modelOptionLabel(option) : catalog ? `${copy.missing}: ${value}` : current.id
  const emptyText = catalog === undefined ? copy.loading : catalog === null ? copy.retry : copy.empty
  return { choices, value, label, scope, emptyText, copy, lang }
}
