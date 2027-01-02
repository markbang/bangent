import { CommandPalette } from '@bangent/ui'
import type { IconName, PaletteCommand } from '@bangent/ui'
import { useState } from 'react'
import { availableSections } from '../settings/sections'
import type { SettingsLocation } from '../settings/sections'
import { useFileSearch } from './use-file-search'
import type { FileScope } from './use-file-search'
import { useI18n } from '../i18n/locale'

/** Something the palette can do, with what it runs. Only what applies to the page right now is passed in. */
export type ChatCommand = Omit<PaletteCommand, 'icon'> & { icon?: IconName; run: () => void }

export type ChatCommands = { chat: ReadonlyArray<ChatCommand>; app: ReadonlyArray<ChatCommand>; sessions: ReadonlyArray<ChatCommand> }

const strip = ({ run: _run, ...command }: ChatCommand): PaletteCommand => command

/** Keep search on demand. File matches are scoped to the same project as the composer. */
export function CommandMenu({ open, onOpenChange, commands, projects, computer, showSettings, scope, openFile }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  commands: ChatCommands
  projects: ReadonlyArray<ChatCommand>
  computer: boolean
  showSettings: (location: SettingsLocation) => void
  scope: FileScope | undefined
  openFile: (path: string) => void
}) {
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  if (!open && query) {setQuery('')}
  const results = useFileSearch(scope, open ? query.trim() || null : null)
  const files: Array<ChatCommand> = results && !('error' in results) ? results.slice(0, 12).map(path => ({
    value: `file:${path}`, icon: 'file', label: path, run: () => openFile(path),
  })) : []
  const settings: Array<ChatCommand> = availableSections(computer).filter(item => item.id !== 'usage').map(item => ({
    value: `settings:${item.id}`, label: t(item.label), icon: item.icon,
    keywords: [item.id, ...item.keywords.map(key => t(key))], run: () => showSettings({ section: item.id }),
  }))
  const groups = [
    { label: t('commands.thisChat'), commands: commands.chat },
    { label: t('commands.app'), commands: commands.app },
    { label: t('commands.chats'), commands: commands.sessions },
    { label: t('nav.files'), commands: files },
    { label: t('settings.projects'), commands: projects },
    { label: t('common.settings'), commands: settings },
  ]
  return <CommandPalette open={open} onOpenChange={onOpenChange} onQueryChange={setQuery}
    title={t('commands.title')} placeholder={t('commands.placeholder')} emptyText={t('commands.empty')}
    groups={groups.map(group => ({ label: group.label, commands: group.commands.map(strip) }))}
    onRun={value => groups.flatMap(group => group.commands).find(command => command.value === value)?.run()} />
}
