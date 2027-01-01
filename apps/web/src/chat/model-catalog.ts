import { modelKey } from '@bangent/sdk';
import type { CatalogModel, ModelRef } from '@bangent/sdk';
import { useMemo } from 'react'
import { useI18n } from '../i18n/locale'
import { modelOptionLabel, modelOptions } from './composer-model'

/**
 * The session's model and the models Pi offers, as the composer's picker shows them. `catalog` is undefined while Pi is
 * asked and null when asking failed.
 */
export function useModelCatalog(catalog: ReadonlyArray<CatalogModel> | null | undefined, current: ModelRef | undefined) {
  const { locale, t } = useI18n()
  const copy = useMemo(
    () => ({
      list: t('model.list'),
      choose: t('model.choose'),
      search: t('model.search'),
      noMatch: t('model.noMatch'),
      empty: t('model.empty'),
      loading: t('model.loading'),
      retry: t('model.retry'),
      none: t('model.none'),
      context: t('model.context'),
    }),
    [t],
  )
  const { choices, scope } = useMemo(() => modelOptions(catalog ?? [], t, locale), [catalog, locale, t])
  const value = current ? modelKey(current) : undefined
  const option = choices.find((choice) => choice.value === value)
  const label = !current
    ? copy.none
    : option
      ? modelOptionLabel(option)
      : catalog
        ? t('model.missing', { id: current.provider.startsWith('custom-') ? current.id : value ?? current.id })
        : current.id
  const emptyText = catalog === undefined ? copy.loading : catalog === null ? copy.retry : copy.empty
  return { choices, value, label, scope, emptyText, copy, lang: locale }
}
