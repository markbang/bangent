import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { UIMessageChunk } from 'ai'
import { createChatApp } from '../../server/app'
import { RunStore } from '../../server/chat/run-store'
import type { PiBridgeApproval, PiEvent, PiToolResultMessage } from '../../server/chat/types'
import { bridgeExtension, createPiSandboxProvider, type PiHost, piArgv, resolvePiCli, startPiHost } from '../../server/pi'
import { askApproval, type LocalRuntime } from '../../server/runtime'
import { cleanup, open, tempBase } from '../runtime/helpers'
import { write } from '../workspace/helpers'
import { collect, evidence, mapPrompt, startFakeProvider, within } from './helpers'
import { signedIn, testOwner } from '../auth/helpers'

const fake = startFakeProvider()
const hosts: PiHost[] = []
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.cancel()
  await cleanup()
})
afterAll(() => fake.stop())

const bridgeTools = ['bash', 'edit', 'read', 'write']

async function hostIn(project: string, data: string): Promise<{ runtime: LocalRuntime; host: PiHost }> {
  const runtime = await open(data, { bridge: { approval: askApproval, onAudit: () => {} } })
  const host = await startPiHost({ runtime, workspace: 'ws', projectRoot: project, holder: 'chat', agentDir: join(data, 'agent'), stateDir: join(data, 'pi'), provider: fake.provider })
  hosts.push(host)
  return { runtime, host }
}

type Answered = { approval: PiBridgeApproval; requestId: string; confirmed: boolean; recorded: boolean }

/** One prompt through agent_settled; each bridge approval Pi asks about is answered with `answer`. */
async function prompt(host: PiHost, text: string, answer?: (approval: PiBridgeApproval) => boolean) {
  const answered: Answered[] = []
  const events = await within(
    `agent_settled for ${text}`,
    20_000,
    collect(host.rpc.prompt(text), (event) => {
      if (event.type !== 'extension_ui_request' || !event.approval) return
      if (!answer) throw new Error(`unexpected approval for ${event.approval.command}`)
      const confirmed = answer(event.approval)
      answered.push({ approval: event.approval, requestId: event.id, confirmed, recorded: host.respond(event.id, confirmed) })
    }),
  )
  return { events, answered }
}

type ToolEnd = Extract<PiEvent, { type: 'tool_execution_end' }>
const toolEnds = (events: PiEvent[]) => events.filter((e): e is ToolEnd => e.type === 'tool_execution_end')
const resultText = (end: ToolEnd) => ((end.result as { content: { text: string }[] }).content ?? []).map((c) => c.text).join('')
const uiRequests = (events: PiEvent[]) => events.filter((e) => e.type === 'extension_ui_request')
const assistantTexts = (events: PiEvent[]) =>
  events.flatMap((e) => (e.type === 'message_end' && e.message.role === 'assistant' ? [(e.message as { content: { type: string; text?: string }[] }).content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('')] : []))
/** The tool results the model was sent: the newest message of each provider request since `from`, when it is one. */
const toolMessagesSince = (from: number) => fake.requests.slice(from).flatMap((r) => (r.messages.at(-1)?.role === 'tool' ? [r.messages.at(-1)!.text] : []))
const files = (dir: string) => readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort()

describe('Pi on the bridge tools', () => {
  test('Pi runs with --no-builtin-tools and offers exactly bash, read, write and edit; write then read and a read-only bash round-trip through the bridge', async () => {
    const { project, data } = tempBase()
    const argv = piArgv(resolvePiCli(), join(data, 'pi'), fake.provider)
    expect(argv).toContain('--no-builtin-tools')
    expect(argv).not.toContain('--no-tools')
    expect(argv.slice(argv.indexOf(bridgeExtension) - 1, argv.indexOf(bridgeExtension) + 1)).toEqual(['-e', bridgeExtension])

    const from = fake.requests.length
    const { runtime, host } = await hostIn(project, data)
    const wrote = await prompt(host, 'Save it. [[write: notes/hello.txt|hello from pi]]')
    const read = await prompt(host, 'Read it back. [[read: notes/hello.txt]]')
    const cat = await prompt(host, 'Cat it. [[argv: ["cat","notes/hello.txt"]]]')
    const transcript = await host.rpc.messages()
    const offered = fake.requests.slice(from).map((r) => [...r.tools].sort())

    const [writeEnd, readEnd, catEnd] = [toolEnds(wrote.events)[0]!, toolEnds(read.events)[0]!, toolEnds(cat.events)[0]!]
    const catRunId = (catEnd.result as { details: { runId: string } }).details.runId
    const exit = await host.close()
    const agent = runtime.get(host.run.id)!
    const nested = runtime.get(catRunId)!
    const toolResults = transcript.filter((m): m is PiToolResultMessage => m.role === 'toolResult').map((m) => ({ tool: m.toolName, isError: m.isError, text: m.content.map((c) => ('text' in c ? c.text : '')).join('') }))
    const mapped = await mapPrompt(read.events, 'chat-run')

    evidence('tools-offered', { requests: offered.length, tools: offered[0] })
    evidence('write-read', {
      write: { tool: writeEnd.toolName, isError: writeEnd.isError, text: resultText(writeEnd) },
      read: { tool: readEnd.toolName, isError: readEnd.isError, text: resultText(readEnd) },
      bash: { tool: catEnd.toolName, isError: catEnd.isError, text: resultText(catEnd), approvalsAsked: uiRequests(cat.events).length },
      modelSaw: assistantTexts([...read.events, ...cat.events]).filter((t) => t.startsWith('Tool said')),
      transcriptToolResults: toolResults,
      file: readFileSync(join(project, 'notes/hello.txt'), 'utf8'),
      agentRun: { id: agent.id, status: agent.status, exit, pre: agent.preCheckpoint, post: agent.postCheckpoint, postTrusted: agent.postTrusted },
      nestedCat: { id: nested.id, parent: nested.parentRunId === agent.id, mode: nested.mode, pre: nested.preCheckpoint, post: nested.postCheckpoint, postTrusted: nested.postTrusted },
      history: (await runtime.workspace.history('ws')).map((h) => [h.seq, h.kind, h.reason ?? h.from]),
    })
    expect(offered.length).toBeGreaterThanOrEqual(6)
    for (const tools of offered) expect(tools).toEqual(bridgeTools)
    expect(writeEnd).toMatchObject({ toolName: 'write', isError: false })
    expect(resultText(writeEnd)).toBe('Wrote 13 bytes to notes/hello.txt')
    expect(readEnd).toMatchObject({ toolName: 'read', isError: false })
    expect(resultText(readEnd)).toBe('hello from pi')
    expect(catEnd).toMatchObject({ toolName: 'bash', isError: false })
    expect(resultText(catEnd)).toBe(`hello from pi\n[run ${catRunId}: exit 0]`)
    expect(uiRequests(cat.events)).toEqual([])
    expect(toolResults).toEqual([
      { tool: 'write', isError: false, text: 'Wrote 13 bytes to notes/hello.txt' },
      { tool: 'read', isError: false, text: 'hello from pi' },
      { tool: 'bash', isError: false, text: `hello from pi\n[run ${catRunId}: exit 0]` },
    ])
    expect(mapped.message?.parts.find((p) => p.type === 'dynamic-tool')).toMatchObject({ toolName: 'read', state: 'output-available' })
    expect(readFileSync(join(project, 'notes/hello.txt'), 'utf8')).toBe('hello from pi')
    expect(nested).toMatchObject({ mode: 'command', parentRunId: agent.id, status: 'ended', postTrusted: true })
    expect(nested.preCheckpoint).not.toBeNull()
    expect(nested.postCheckpoint).not.toBeNull()
    expect(agent).toMatchObject({ status: 'ended', postTrusted: true })
    expect(agent.postCheckpoint).not.toBeNull()
  }, 60_000)

  test('read, write and edit path errors reach the model with the bridge code and message; nothing on disk changes', async () => {
    const { base, project, data } = tempBase()
    write(project, { 'a.txt': 'original', '.git/config': '[core]' })
    const outside = join(base, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'secret.txt'), 'secret')
    symlinkSync(join(outside, 'secret.txt'), join(project, 'link.txt'))
    symlinkSync(outside, join(project, 'linkdir'))
    const before = { project: files(project), outside: files(outside), secret: 'secret' }
    const { runtime, host } = await hostIn(project, data)

    const cases = [
      ['absolute', `[[write: ${join(outside, 'abs.txt')}|x]]`, 'path_absolute'],
      ['dotdot', '[[write: ../outside/up.txt|x]]', 'path_escape'],
      ['symlink file', '[[write: link.txt|x]]', 'path_symlink_file'],
      ['symlink dir', '[[write: linkdir/new.txt|x]]', 'path_symlink_dir'],
      ['.git write', '[[write: .git/hooks/pre-commit|x]]', 'path_protected'],
      ['.git edit', '[[edit: .git/config|core|pwned]]', 'path_protected'],
      ['read through symlink dir', '[[read: linkdir/secret.txt]]', 'path_symlink_dir'],
      ['read symlink file', '[[read: link.txt]]', 'path_symlink_file'],
      ['edit dotdot', '[[edit: ../outside/secret.txt|secret|pwned]]', 'path_escape'],
    ] as const
    const seen: Record<string, { tool: string; isError: boolean; text: string; modelGot: string | undefined }> = {}
    for (const [name, text, code] of cases) {
      const from = fake.requests.length
      const { events } = await prompt(host, text)
      const end = toolEnds(events)[0]!
      seen[name] = { tool: end.toolName, isError: end.isError, text: resultText(end), modelGot: toolMessagesSince(from)[0] }
      expect(end.isError).toBe(true)
      expect(resultText(end)).toStartWith(`${code}: `)
      expect(seen[name]!.modelGot).toBe(resultText(end))
      expect(assistantTexts(events).at(-1)).toBe(`Tool said: ${resultText(end)}`)
    }
    await host.close()
    evidence('path-errors', seen)
    expect(files(project)).toEqual(before.project)
    expect(files(outside)).toEqual(before.outside)
    expect(readFileSync(join(outside, 'secret.txt'), 'utf8')).toBe('secret')
    expect(readFileSync(join(project, '.git/config'), 'utf8')).toBe('[core]')
    expect(runtime.children(host.run.id)).toEqual([])
  }, 60_000)

  test('approve: a writing bash asks through the extension UI, runs once as a nested command with pre and post checkpoints, and can be rewound', async () => {
    const { project, data } = tempBase()
    write(project, { 'a.txt': 'original' })
    const { runtime, host } = await hostIn(project, data)
    const from = fake.requests.length
    const { events, answered } = await prompt(host, 'Write it. [[argv: ["sh","-c","printf approved > approved.txt"]]]', () => true)
    const end = toolEnds(events)[0]!
    const runId = (end.result as { details: { runId: string } }).details.runId
    const children = runtime.children(host.run.id)
    const pendingAfter = host.run.bridge!.pending()
    const mapped = await mapPrompt(events, 'chat-run')
    await host.close()
    const nested = runtime.get(runId)!
    const fileBeforeRewind = readFileSync(join(project, 'approved.txt'), 'utf8')
    const rewound = await runtime.rewind(runId, 'before')

    evidence('approve', {
      asked: uiRequests(events).map((e) => ({ method: (e as { method: string }).method, title: (e as { title?: string }).title, approval: (e as { approval?: unknown }).approval })),
      answered,
      dataApproval: mapped.chunks.filter((c) => c.type === 'data-approval'),
      result: { isError: end.isError, text: resultText(end) },
      modelGot: toolMessagesSince(from),
      nested: { id: nested.id, parent: nested.parentRunId, mode: nested.mode, pre: nested.preCheckpoint, post: nested.postCheckpoint, postTrusted: nested.postTrusted },
      fileBeforeRewind,
      rewound: { seq: rewound.seq, kind: rewound.kind },
      afterRewind: files(project),
    })
    expect(answered).toHaveLength(1)
    expect(answered[0]!).toMatchObject({ confirmed: true, recorded: true, approval: { argv: ['sh', '-c', 'printf approved > approved.txt'], cwd: '', command: "sh -c 'printf approved > approved.txt'" } })
    expect(mapped.chunks.filter((c) => c.type === 'data-approval')).toEqual([
      { type: 'data-approval', id: answered[0]!.requestId, data: { runId: 'chat-run', requestId: answered[0]!.requestId, approvalId: answered[0]!.approval.approvalId, question: 'Run this command?', command: "sh -c 'printf approved > approved.txt'" } },
    ])
    expect(end).toMatchObject({ toolName: 'bash', isError: false })
    expect(resultText(end)).toBe(`[run ${runId}: exit 0]`)
    expect(children.map((c) => c.id)).toEqual([runId])
    expect(pendingAfter).toEqual([])
    expect(nested).toMatchObject({ mode: 'command', parentRunId: host.run.id, status: 'ended', postTrusted: true })
    expect(nested.preCheckpoint).not.toBeNull()
    expect(nested.postCheckpoint).not.toBeNull()
    expect(fileBeforeRewind).toBe('approved')
    expect(files(project)).toEqual(['a.txt'])
  }, 60_000)

  test('deny: the user cancels a write attempt; nothing runs, no nested run or checkpoint, and the model sees the denial', async () => {
    const { project, data } = tempBase()
    write(project, { 'a.txt': 'original' })
    const { runtime, host } = await hostIn(project, data)
    const historyBefore = (await runtime.workspace.history('ws')).length
    const from = fake.requests.length
    const { events, answered } = await prompt(host, 'Write it. [[argv: ["sh","-c","printf denied > denied.txt"]]]', () => false)
    const end = toolEnds(events)[0]!
    const historyDuring = (await runtime.workspace.history('ws')).length
    const transcript = await host.rpc.messages()
    await host.close()
    const toolResult = transcript.filter((m): m is PiToolResultMessage => m.role === 'toolResult').at(-1)!

    evidence('deny', {
      answered,
      result: { isError: end.isError, text: resultText(end) },
      modelGot: toolMessagesSince(from),
      modelReplied: assistantTexts(events).at(-1),
      transcriptToolResult: { tool: toolResult.toolName, isError: toolResult.isError, text: toolResult.content.map((c) => ('text' in c ? c.text : '')).join('') },
      nestedRuns: runtime.children(host.run.id).length,
      checkpointsAddedDuringRun: historyDuring - historyBefore,
      projectFiles: files(project),
    })
    expect(answered).toMatchObject([{ confirmed: false, recorded: true }])
    expect(end).toMatchObject({ toolName: 'bash', isError: true })
    expect(resultText(end)).toBe('approval_required: the user declined sh; nothing ran')
    expect(toolMessagesSince(from)).toEqual(['approval_required: the user declined sh; nothing ran'])
    expect(assistantTexts(events).at(-1)).toBe('Tool said: approval_required: the user declined sh; nothing ran')
    expect(toolResult).toMatchObject({ toolName: 'bash', isError: true })
    expect(runtime.children(host.run.id)).toEqual([])
    expect(historyDuring).toBe(historyBefore)
    expect(existsSync(join(project, 'denied.txt'))).toBe(false)
    expect(files(project)).toEqual(['a.txt'])
  }, 60_000)
})

describe('the chat app answers a bridge approval', () => {
  async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, buffer: { text: string }, stop: (chunk: UIMessageChunk) => boolean): Promise<UIMessageChunk[]> {
    const chunks: UIMessageChunk[] = []
    for (;;) {
      let at: number
      while ((at = buffer.text.indexOf('\n\n')) !== -1) {
        const frame = buffer.text.slice(0, at)
        buffer.text = buffer.text.slice(at + 2)
        const data = frame.split('\n').find((line) => line.startsWith('data: '))
        if (!data) continue
        const chunk = JSON.parse(data.slice('data: '.length)) as UIMessageChunk
        chunks.push(chunk)
        if (stop(chunk)) return chunks
      }
      const { value, done } = await reader.read()
      if (done) return chunks
      buffer.text += new TextDecoder().decode(value)
    }
  }

  test('POST /api/chat streams a data-approval part; POST /api/chat/:runId/approvals/:requestId cancels it once and Pi gets the denial', async () => {
    const { project, data } = tempBase()
    const { runtime, host } = await hostIn(project, data)
    const store = new RunStore({ path: ':memory:' })
    const owner = await testOwner()
    const app = signedIn(createChatApp({ auth: owner.auth, provider: createPiSandboxProvider(host), store }), owner.session)
    const response = await app.fetch(
      new Request('http://localhost/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Touch it. [[argv: ["touch","chat.txt"]]]' }] }] }),
      }),
    )
    const runId = response.headers.get('x-run-id')!
    const reader = response.body!.getReader()
    const buffer = { text: '' }
    const head = await within('data-approval', 20_000, readUntil(reader, buffer, (c) => c.type === 'data-approval'))
    const part = head.at(-1) as Extract<UIMessageChunk, { type: `data-${string}` }> & { data: { runId: string; requestId: string; command: string } }
    const answer = (confirmed: unknown, path = `/api/chat/${runId}/approvals/${part.data.requestId}`) =>
      app.fetch(new Request(`http://localhost${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirmed }) }))
    const bad = await answer('yes')
    const wrongRun = await answer(false, `/api/chat/other-run/approvals/${part.data.requestId}`)
    const first = await answer(false)
    const second = await answer(true)
    const rest = await within('finish', 20_000, readUntil(reader, buffer, (c) => c.type === 'finish'))
    await reader.cancel()
    store.close()
    await host.close()
    const toolError = rest.find((c) => c.type === 'tool-output-error') as { errorText: string } | undefined

    evidence('chat-approval', {
      part: { type: part.type, data: part.data },
      bad: [bad.status, await bad.json()],
      wrongRun: [wrongRun.status, await wrongRun.json()],
      first: [first.status, await first.json()],
      second: [second.status, await second.json()],
      toolError: toolError?.errorText,
      nestedRuns: runtime.children(host.run.id).length,
    })
    expect(part.data).toMatchObject({ runId, command: 'touch chat.txt' })
    expect(bad.status).toBe(400)
    expect(wrongRun.status).toBe(404)
    expect(first.status).toBe(200)
    expect(second.status).toBe(404)
    expect(toolError?.errorText).toBe('approval_required: the user declined touch; nothing ran')
    expect(rest.at(-1)).toMatchObject({ type: 'finish' })
    expect(existsSync(join(project, 'chat.txt'))).toBe(false)
    expect(runtime.children(host.run.id)).toEqual([])
  }, 60_000)
})
