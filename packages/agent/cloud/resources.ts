import { parse } from 'yaml'
import { piConfig, piSwitches } from '@bangent/protocol'
import type { PiCommandInfo, PiSwitches } from '@bangent/protocol'
import type { Env, SessionContext } from './contracts'
import { ClientError } from './contracts'

export type Resources = { instructions: string; switches: PiSwitches; search?: string }
type Command = PiCommandInfo & { path: string; body: string; manual: boolean }
const names = ['AGENTS.override.md', 'AGENTS.md', 'AGENTS.MD', 'CLAUDE.md', 'CLAUDE.MD']
const skillPath = /^(?:\.pi\/(?:agent\/)?|\.agents\/)skills\/(?:([^/]+)\.md|(?:.+\/)?([^/]+)\/SKILL\.md)$/
const promptPath = /^\.pi\/(?:agent\/)?prompts\/([^/]+)\.md$/

function markdown(path: string, text: string): Command | undefined {
  const skill = skillPath.exec(path)
  const prompt = promptPath.exec(path)
  if (!skill && !prompt) {return}
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)
  const body = text.slice(match?.[0].length ?? 0).trim()
  if (!body) {return}
  let front: unknown
  if (match) {
    try {front = parse(match[1], { maxAliasCount: 0, logLevel: 'silent' })} catch {return}
  }
  const meta = front && typeof front === 'object' ? front : {}
  const raw = 'name' in meta && typeof meta.name === 'string' ? meta.name : undefined
  const id = prompt?.[1] ?? raw ?? skill?.[1] ?? skill?.[2]
  if (!id || !/^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,79}$/u.test(id) || !skill && ['brief', 'handoff'].includes(id)) {return}
  const description = 'description' in meta && typeof meta.description === 'string' ? meta.description : body.split('\n')[0]
  return { name: skill ? `skill:${id}` : id, source: skill ? 'skill' : 'prompt', path, body,
    manual: 'disable-model-invocation' in meta && meta['disable-model-invocation'] === true,
    description: description.slice(0, 384) }
}

/** Resolve one immutable loadout at prompt admission. Display history keeps the original slash command. */
export async function resources(env: Env, info: SessionContext) {
  const commands = new Map<string, Command>()
  const loaded: Resources = { instructions: '', switches: {} }
  const blocks: Array<string> = []
  let system = ''
  const { pi, session } = info
  async function add(id: string, global: boolean) {
    const snapshot = await env.WORKSPACES.getByName(id).piFiles(global, global || !!pi?.trusted)
    const prefix = global ? '.pi/agent/' : '.pi/'
    const files = new Map(snapshot.files.map(item => [item.path, item.text]))
    const settings = piConfig(files.get(prefix + 'settings.json'))
    Object.assign(loaded.switches, piSwitches(settings ?? {}, snapshot.extensions))
    if (global) {
      const search = piConfig(files.get(prefix + 'web-search.json'))?.provider
      if (typeof search === 'string' && search.length < 64) {loaded.search = search}
    }
    for (const name of names) {
      const path = global ? prefix + name : name
      const value = files.get(path)?.trim()
      if (value) {blocks.push(`${global ? '~/' : ''}${path}:\n${value.slice(0, 12_000)}`); break}
    }
    system = files.get(prefix + 'SYSTEM.md')?.trim().slice(0, 8000) || system
    const extra = files.get(prefix + 'APPEND_SYSTEM.md')?.trim()
    if (extra) {blocks.push(extra.slice(0, 4000))}
    for (const [path, text] of files) {
      const command = markdown(path, text)
      if (command) {commands.set(command.name, { ...command, path: global ? `~/${path}` : path })}
    }
  }
  if (pi && !session.shared && !session.archived) {
    if (pi.home) {await add(pi.home, true)}
    await add(session.project, false)
  }
  const skills = [...commands.values()].flatMap(({ name, description, path, source, manual }) =>
    source === 'skill' && !manual ? [JSON.stringify({ name, description, path })] : [])
  if (skills.length) {
    blocks.push('Available skills. When applicable, read the corresponding file first; resolve references relative to its directory. ' +
      (pi?.mount ? 'In bash, global skills are under $BANGENT_HOME, never the host HOME.' : 'Global skills are available through read, not the device HOME.') +
      '\n' + skills.join('\n').slice(0, 14_000))
  }
  loaded.instructions = [system, ...blocks].filter(Boolean).join('\n\n')
  return { loaded, commands }
}

function substitute(body: string, args: Array<string>) {
  const get = (key: string) => key === '@' || key === 'ARGUMENTS' ? args.join(' ') : args[Number(key) - 1] ?? ''
  return body.replaceAll(/\$\{(\d+|ARGUMENTS|@):-([^}]*)\}|\$\{@:(\d+)(?::(\d+))?\}|\$(ARGUMENTS|@|\d+)/g,
    (_, key: string, fallback: string, first: string, count: string, simple: string) => {
      if (key) {return get(key) || fallback}
      if (first) {return args.slice(Math.max(0, Number(first) - 1)).slice(0, count ? Number(count) : undefined).join(' ')}
      return get(simple)
    })
}

export function expand(text: string, commands: Map<string, Command>) {
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text.trim())
  const command = match && commands.get(match[1])
  if (!command) {return text}
  const tail = match[2] ?? ''
  if (command.source === 'skill') {return `Use skill ${command.path}:\n${command.body}\n\n${tail}`}
  const args = Array.from(tail.matchAll(/"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|(\S+)/g),
    part => (part[1] ?? part[2] ?? part[3]).replaceAll(/\\(['"])/g, '$1'))
  // Bound interpolation even for a template with thousands of repeated $@ references.
  const refs = command.body.match(/\$(?:\{|ARGUMENTS|@|\d)/g)?.length ?? 0
  if (refs * tail.length + command.body.length > 200_000) {throw new ClientError('template-too-large', 413)}
  return substitute(command.body, args)
}
