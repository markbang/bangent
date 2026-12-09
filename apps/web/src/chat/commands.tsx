import { CommandPalette } from '@bangent/ui'
import type { IconName, PaletteCommand } from '@bangent/ui'
import { useI18n } from '../i18n/locale'

/** Something the palette can do, with what it runs. Only what applies to the page right now is passed in. */
export type ChatCommand = Omit<PaletteCommand, 'icon'> & { icon?: IconName; run: () => void }

export type ChatCommands = { chat: ReadonlyArray<ChatCommand>; app: ReadonlyArray<ChatCommand>; sessions: ReadonlyArray<ChatCommand> }

const strip = ({ run: _run, ...command }: ChatCommand): PaletteCommand => command

/** Ctrl/⌘ K: the session's own actions first, then the app's, then every loaded chat to jump to. */
export function CommandMenu({ open, onOpenChange, commands }: { open: boolean; onOpenChange: (open: boolean) => void; commands: ChatCommands }) {
  const { t } = useI18n()
  const all = [...commands.chat, ...commands.app, ...commands.sessions]
  return (
    <CommandPalette
      open={open}
      onOpenChange={onOpenChange}
      title={t('commands.title')}
      placeholder={t('commands.placeholder')}
      emptyText={t('commands.empty')}
      groups={[
        { label: t('commands.thisChat'), commands: commands.chat.map(strip) },
        { label: t('commands.app'), commands: commands.app.map(strip) },
        { label: t('commands.chats'), commands: commands.sessions.map(strip) },
      ]}
      onRun={(value) => all.find((command) => command.value === value)?.run()}
    />
  )
}
