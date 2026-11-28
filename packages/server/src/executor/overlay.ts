/** Where a command runs on a chat's layer: `lower` (the main folder) with `upper` on top; `work` is overlayfs' own directory beside `upper`. */
export type OverlaySpec = { lower: string; upper: string; work: string }

export type OverlayTools = { unshare: string; mount: string; setpriv: string }

/**
 * Run by `unshare` in the command's new user namespace (the user mapped to itself) and mount namespace: mounts the overlay on
 * `lower` itself, so the command sees the chat's view at the main folder's own path, then execs the command through `setpriv`
 * with every capability dropped. `unshare`, the script and `setpriv` each exec the next, so the command keeps the run's pid.
 * The mount ends with the namespace, when the command's last process exits.
 */
const script = [
  'lower=$1 upper=$2 work=$3 cwd=$4 mount=$5 setpriv=$6',
  'shift 6',
  '"$mount" -t overlay overlay -o "lowerdir=$lower,upperdir=$upper,workdir=$work,userxattr" "$lower" || { echo "bangent: could not mount the chat\'s layer on $lower" >&2; exit 125; }',
  'cd "$lower/$cwd" || exit 125',
  'exec "$setpriv" --inh-caps=-all --ambient-caps=-all --bounding-set=-all -- "$@"',
].join('\n')

export function overlayArgv(tools: OverlayTools, overlay: OverlaySpec, cwd: string, command: readonly string[]): string[] {
  return [tools.unshare, '--user', '--map-current-user', '--keep-caps', '--mount', '--', '/bin/sh', '-c', script, 'bangent-layer', overlay.lower, overlay.upper, overlay.work, cwd, tools.mount, tools.setpriv, ...command]
}

/** overlayfs takes its directories in one option string, where these characters separate or escape. */
export function overlayPathProblem(path: string): string | undefined {
  return /[,:\\\n]/.test(path) ? `${path} has a comma, colon, backslash or newline, which an overlay mount cannot name` : undefined
}
