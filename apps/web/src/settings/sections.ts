import type { IconName } from '@bangent/ui'
import type { MessageKey } from '../i18n/messages'

export const sections = [
  { id: 'general', group: 'settings.preferences', label: 'settings.general', icon: 'sliders', keywords: ['appearance.title', 'common.language', 'common.signOut'] },
  { id: 'models', group: 'settings.ai', label: 'settings.models', icon: 'box', keywords: ['settings.defaultModel', 'tuning.title'] },
  { id: 'providers', group: 'settings.ai', label: 'provider.title', icon: 'plug', keywords: ['provider.add', 'provider.models'] },
  { id: 'extensions', group: 'settings.ai', label: 'settings.extensionsLabel', icon: 'puzzle', keywords: ['settings.extensions', 'pi.mount', 'pi.trust'] },
  { id: 'projects', group: 'settings.workspace', label: 'settings.projects', icon: 'folder', keywords: ['computer.brief', 'computer.device', 'computer.gpu'] },
  { id: 'devices', group: 'settings.workspace', label: 'settings.devices', icon: 'monitor', keywords: ['computer.pair', 'computer.online'] },
  { id: 'storage', group: 'settings.workspace', label: 'settings.storage', icon: 'database', keywords: ['computer.move', 'settings.volumes'] },
  { id: 'environment', group: 'settings.workspace', label: 'settings.environment', icon: 'terminal', keywords: ['environment.add'] },
  { id: 'usage', group: 'settings.system', label: 'common.usage', icon: 'chart', keywords: ['usage.cost', 'usageReport.tokens'] },
  { id: 'diagnostics', group: 'settings.system', label: 'settings.diagnostics', icon: 'pulse', keywords: ['diagnostics.title', 'diagnostics.run'] },
] as const satisfies ReadonlyArray<{ id: string; group: MessageKey; label: MessageKey; icon: IconName; keywords: ReadonlyArray<MessageKey> }>

export type SectionId = typeof sections[number]['id']
export type SettingsLocation = { section?: SectionId; target?: string }

export function availableSections(computer: boolean) {
  return sections.filter(item => computer || (item.group !== 'settings.workspace' && item.id !== 'providers'))
}

export function settingsLocation(search: { section?: unknown; target?: unknown }): SettingsLocation {
  const section = sections.find(item => item.id === search.section)?.id
  if (!section) {return {}}
  return typeof search.target === 'string' && ['projects', 'devices', 'storage'].includes(section)
    ? { section, target: search.target } : { section }
}
