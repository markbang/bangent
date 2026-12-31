import type { PiCommandInfo, UiDialog } from '@bangent/protocol'
import type { SessionContext } from './contracts'
import { textOf } from './transcript'
import type { Transcript } from './transcript'

export type Editor = { dialog: UiDialog; revision: string }
export const commands: Array<PiCommandInfo> = [
  { name: 'brief', source: 'extension', description: 'Review the project brief · 查看或编辑项目交接' },
  { name: 'handoff', source: 'extension', description: 'Draft a handoff from recent replies · 从近期回复整理交接稿' },
]

export function projectEditor(info: SessionContext, history: Transcript, command: string): Editor | undefined {
  if (!info.brief || !commands.some(item => command === `/${item.name}`)) {return}
  const { revision, body } = info.brief
  const latest = command === '/handoff' ? history.messages.filter(message => message.role === 'assistant' && message.stopReason === 'stop')
    .slice(-4).map(textOf).join('\n\n').slice(-2000) : ''
  const prefill = [body, latest].filter(Boolean).join('\n\n').slice(0, 4000)
  return { revision, dialog: { type: 'extension_ui_request', id: crypto.randomUUID(), method: 'editor', title: 'Project brief · 项目交接 (4000)', prefill } }
}
