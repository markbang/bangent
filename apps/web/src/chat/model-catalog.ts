import { type CatalogModel, type ModelRef, modelKey } from '@bangent/sdk'
import { useMemo, useSyncExternalStore } from 'react'
import { modelOptionLabel, modelOptions } from './composer-model'

const labels = {
  en: {
    list: 'Models', choose: 'Choose model', search: 'Search models', noMatch: 'No matching models',
    empty: 'No models configured', loading: 'Loading models…', retry: 'Could not load models. Reopen to retry.',
    none: 'No model', missing: 'Unavailable', context: 'Context',
  },
  zh: {
    list: '模型', choose: '选择模型', search: '搜索模型', noMatch: '没有匹配的模型',
    empty: '尚未配置模型', loading: '正在加载模型…', retry: '模型加载失败，重新打开可重试。',
    none: '无模型', missing: '不可用', context: '上下文',
  },
}

function onLanguageChange(notify: () => void) {
  window.addEventListener('languagechange', notify)
  return () => window.removeEventListener('languagechange', notify)
}

/**
 * The session's model and the models Pi offers, as the composer's picker shows them. `catalog` is undefined while Pi is
 * asked and null when asking failed.
 */
export function useModelCatalog(catalog: readonly CatalogModel[] | null | undefined, current: ModelRef | undefined) {
  const zh = useSyncExternalStore(onLanguageChange, () => /^zh\b/i.test(navigator.language), () => false)
  const lang = zh ? 'zh' : 'en'
  const copy = labels[lang]
  const { choices, scope } = useMemo(() => modelOptions(catalog ?? [], lang), [catalog, lang])
  const value = current ? modelKey(current) : undefined
  const option = choices.find((choice) => choice.value === value)
  const label = !current ? copy.none : option ? modelOptionLabel(option) : catalog ? `${copy.missing}: ${value}` : current.id
  const emptyText = catalog === undefined ? copy.loading : catalog === null ? copy.retry : copy.empty
  return { choices, value, label, scope, emptyText, copy, lang }
}
