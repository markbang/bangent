import { createSessionView, type SessionView } from '@bangent/sdk'

export const specimenCopy = {
  en: {
    theme: 'Appearance', back: 'Back to chat', paper: 'Paper', graphite: 'Graphite', ink: 'Ink', iris: 'Iris', ember: 'Ember',
    controls: 'Controls', file: 'File', noFiles: 'No files', show: 'Show options', clear: 'Clear', fileHint: 'Find a file',
    review: 'Review diff', close: 'Close', apply: 'Apply', applied: 'Applied', undo: 'Undo', diff: 'Diff', terminal: 'Terminal',
    conversation: 'Conversation', title: 'Restore the selection', reply: 'The cursor returns to the saved position.',
    icon: 'Icons', type: 'Type', session: 'Session history', ready: 'Ready', running: 'Running',
  },
  zh: {
    theme: '外观', back: '返回对话', paper: '纸白', graphite: '石墨', ink: '墨色', iris: '鸢尾蓝', ember: '余烬',
    controls: '控件', file: '文件', noFiles: '没有匹配的文件', show: '显示选项', clear: '清除', fileHint: '查找文件',
    review: '查看差异', close: '关闭', apply: '应用', applied: '已应用', undo: '撤销', diff: '差异', terminal: '终端',
    conversation: '对话', title: '恢复编辑器选区', reply: '再次打开文件时，光标会回到保存的位置。',
    icon: '图标', type: '字体', session: '会话记录', ready: '就绪', running: '运行中',
  },
} as const

export type SpecimenCopy = (typeof specimenCopy)[keyof typeof specimenCopy]

export type SpecimenFile = { value: string; label: string; before: string; after: string }

export const specimenFiles: readonly SpecimenFile[] = [
  { value: 'src/editor/selection.ts', label: 'src/editor/selection.ts', before: 'editor.setCursor(0)', after: 'editor.setSelection(saved)' },
  { value: 'src/editor/history.ts', label: 'src/editor/history.ts', before: 'history.clear()', after: 'history.restore(path)' },
]

export function specimenDiff(file: SpecimenFile): string {
  return `--- a/${file.value}\n+++ b/${file.value}\n@@ -1 +1 @@\n-${file.before}\n+${file.after}`
}

export function specimenView(copy: SpecimenCopy): SessionView {
  return createSessionView({
    messages: [
      { role: 'user', content: copy.title, timestamp: 0 },
      { role: 'assistant', content: [{ type: 'text', text: copy.reply }], stopReason: 'stop', timestamp: 0 },
    ],
  })
}
