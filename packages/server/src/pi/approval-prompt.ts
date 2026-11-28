/**
 * How the bridge extension asks Pi's `ctx.ui.confirm` about a pending bash approval, and how the host finds the approval
 * in the `extension_ui_request` Pi emits for it. Loaded by Pi (Node) and by the server, so it imports nothing.
 */

export const approvalQuestion = 'Run this command?'

const marker = '\napproval:'

const quote = (arg: string) => (/^[A-Za-z0-9_./=:,@%+-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`)

/** The argv as one shell-quoted line, with its working directory when it is not the workspace root. */
export function commandLine(argv: readonly string[], cwd: string): string {
  const line = argv.map(quote).join(' ')
  return cwd === '' ? line : `${line}  (in ${cwd})`
}

export function approvalMessage(approvalId: string, argv: readonly string[], cwd: string): string {
  return `${commandLine(argv, cwd)}${marker}${approvalId}`
}

export function approvalIdOf(message: unknown): string | undefined {
  if (typeof message !== 'string') return undefined
  const at = message.lastIndexOf(marker)
  if (at === -1) return undefined
  const id = message.slice(at + marker.length)
  return /^[A-Za-z0-9_-]{1,128}$/.test(id) ? id : undefined
}
