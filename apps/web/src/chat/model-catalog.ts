import { defaultModel, type SettingsView } from '@bangent/sdk'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { api } from '../api'
import { modelOptionLabel, modelOptions } from './composer-model'

const labels = {
  en: {
    list: 'Models', choose: 'Choose model', search: 'Search models', noMatch: 'No matching models', follow: 'Follow default',
    empty: 'No models configured', loading: 'Loading models…', retry: 'Could not load models. Reopen to retry.',
    model: 'Model', none: 'No model', failed: 'Models unavailable', missing: 'Unavailable', context: 'Context',
  },
  zh: {
    list: '模型', choose: '选择模型', search: '搜索模型', noMatch: '没有匹配的模型', follow: '跟随平台默认',
    empty: '尚未配置模型', loading: '正在加载模型…', retry: '模型加载失败，重新打开可重试。',
    model: '模型', none: '无模型', failed: '模型列表不可用', missing: '不可用', context: '上下文',
  },
}

function onLanguageChange(notify: () => void) {
  window.addEventListener('languagechange', notify)
  return () => window.removeEventListener('languagechange', notify)
}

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
  const zh = useSyncExternalStore(onLanguageChange, () => /^zh\b/i.test(navigator.language), () => false)
  const lang = zh ? 'zh' : 'en'
  const copy = labels[lang]
  const { choices, scope } = useMemo(() => modelOptions(view ?? undefined, copy.follow, lang), [view, copy, lang])
  const current = choices.find((option) => option.value === selection)
  const label = !view ? (view === null ? copy.failed : copy.model) : view.provider === 'fake' ? 'Fake' : selection === defaultModel
    ? current?.detail ?? copy.none
    : current ? modelOptionLabel(current) : `${copy.missing}: ${selection}`
  const emptyText = view === undefined ? copy.loading : view === null ? copy.retry : copy.empty
  return { choices, refresh, label, scope, emptyText, copy, lang }
}
