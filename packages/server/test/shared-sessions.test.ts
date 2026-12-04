import { afterAll, expect, test } from 'bun:test'
import { createClient } from '@bangent/sdk'
import type { AttachmentAnswer } from '@bangent/protocol'
import { paths } from '@bangent/protocol'
import { boot, cleanup, follow, parseTestBody, put, settled, tempBase } from './helpers'
import { realpathSync } from 'node:fs'
import { join } from 'node:path'

afterAll(cleanup)

test('public polls see live assistant text only while shared', async () => {
  const server = await boot(tempBase())
  const owner = createClient({ baseUrl: 'http://localhost', fetch: (input, init) => server.app.fetch(new Request(input, init)) })
  const guest = createClient({ baseUrl: 'http://localhost', fetch: async (input, init) => server.api.fetch(new Request(input, init)) })
  try {
    const id = await server.session()
    const poll = () => server.api.request(paths.sharedSession(id))
    expect((await poll()).status).toBe(404)
    expect((await owner.sessions.setShared(id, true)).shared).toBe(true)
    expect(await guest.shared.session(id)).toEqual({ title: 'Untitled', messages: [] })
    expect(server.pi.hosts.get(id)).toBeUndefined()
    expect((await poll()).headers.get('cache-control')).toBe('no-store')
    for (const path of [paths.session(id), paths.events(id), paths.files(id), paths.settings]) {
      expect((await server.api.request(path, { headers: { 'x-bangent-owner': server.ownerId } })).status).toBe(401)
    }
    expect((await server.api.request(paths.session(id), { method: 'PATCH', headers: { origin: 'http://localhost' }, body: '{"shared":true}' })).status).toBe(401)
    await server.prompt(id, '[[slow]]')
    let { messages } = await guest.shared.session(id)
    const deadline = Date.now() + 5000
    while (!messages[1] && Date.now() < deadline) {
      await Bun.sleep(25)
      ;({ messages } = await guest.shared.session(id))
    }
    expect(messages[0]).toEqual({ role: 'user', text: '[[slow]]' })
    expect(messages[1]?.role).toBe('assistant')
    expect(messages[1]?.text).not.toContain('w59')
    expect(messages[1]?.text).toMatch(/^w0 /)
    expect((await owner.sessions.setShared(id, false)).shared).toBeUndefined()
    expect((await poll()).status).toBe(404)
    await owner.sessions.abort(id)
    await owner.sessions.setShared(id, true)
    await owner.sessions.delete(id)
    expect((await poll()).status).toBe(404)
  } finally { await server.close() }
}, 30_000)

test('saved Pi history exposes only text, omits private fields and never starts Pi', async () => {
  const base = tempBase()
  const server = await boot(base)
  try {
    const id = await server.session()
    const from = await server.snapshot(id)
    await server.prompt(id, 'hello')
    await follow(server, id, settled, { from })
    await server.call('PATCH', paths.session(id), { shared: true, title: 'Public' })
    await server.call('PUT', paths.draft(id), { draft: 'private draft' })
    const guest = createClient({ baseUrl: 'http://localhost', fetch: async (input, init) => server.api.fetch(new Request(input, init)) })
    const poll = () => guest.shared.session(id)
    const live = await poll()
    expect(live).toEqual({ title: 'Public', messages: [{ role: 'user', text: 'hello' }, { role: 'assistant', text: 'ack: hello' }] })
    await server.pi.hosts.stop(id)
    expect(await poll()).toEqual(live)
    const attachmentsRoot = realpathSync(join(base, 'data', 'attachments'))
    const storedPath = join(attachmentsRoot, id, '11111111-1111-4111-8111-111111111111')
    const file = join(base, 'mixed.jsonl')
    const records = [
      { role: 'user', content: [{ type: 'text', text: `question\n\n[Attached file private.txt: ${storedPath} (text/plain, 12 bytes)]` }, { type: 'image', data: 'secret' }] },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'secret' }, { type: 'toolCall', arguments: { secret: true } }, { type: 'text', text: 'answer' }] },
      { role: 'toolResult', content: [{ type: 'text', text: 'secret' }] },
    ]
    put(file, [{ type: 'session', version: 3, id, cwd: base }, ...records.map((message, i) => ({ type: 'message', id: String(i), parentId: i ? String(i - 1) : null, message }))].map((line) => JSON.stringify(line)).join('\n'))
    server.store.setPiSessionFile(id, file)
    expect(await poll()).toEqual({ title: 'Public', messages: [{ role: 'user', text: 'question' }, { role: 'assistant', text: 'answer' }] })
    expect(server.pi.hosts.get(id)).toBeUndefined()
  } finally { await server.close() }
}, 30_000)

test('shared transcript preserves marker prose, strips trailing attachment notes and redacts server paths across live and saved views', async () => {
  const base = tempBase()
  const server = await boot(base)
  const guest = createClient({ baseUrl: 'http://localhost', fetch: async (input, init) => server.api.fetch(new Request(input, init)) })
  const upload = async (id: string, name: string, type: string, content: string) => {
    const form = new FormData()
    form.append('file', new File([new TextEncoder().encode(content)], name, { type }))
    const response = await server.app.fetch(new Request(`http://localhost/api/sessions/${id}/attachments`, { method: 'POST', body: form }))
    expect(response.status).toBe(201)
    return parseTestBody<AttachmentAnswer>(await response.text()).attachment.id
  }
  try {
    const id = await server.session()
    await server.call('PATCH', paths.session(id), { shared: true })

    // 1. Attachment-only first turn: user message omitted, auto-title must not use the filename, server path never leaked.
    const onlyA = await upload(id, '机密: (draft) [v1].txt', 'text/plain', 'secret one')
    const onlyB = await upload(id, 'notes (copy), v2.md', 'text/markdown', 'secret two')
    let from = await server.snapshot(id)
    await server.prompt(id, '', { attachments: [onlyA, onlyB] })
    await follow(server, id, settled, { from })

    const afterAttachmentOnly = await guest.shared.session(id)
    expect(afterAttachmentOnly.title).toBe('Untitled')
    expect(afterAttachmentOnly.messages.filter((message) => message.role === 'user')).toEqual([])
    expect(afterAttachmentOnly.messages.length).toBe(1)
    expect(afterAttachmentOnly.messages[0]?.role).toBe('assistant')
    expect(afterAttachmentOnly.messages[0]?.text).not.toContain('bangent-test-')
    expect(afterAttachmentOnly.messages[0]?.text).not.toContain(onlyA)
    expect(afterAttachmentOnly.messages[0]?.text).not.toContain(onlyB)

    // 2. Prose + code mentioning `[Attached file ` with subsequent text, no real attachment (<= 60 chars so fake model echoes all of it).
    const prose = 'Use `[Attached file demo.txt]` here.\nNext line stays.'
    from = await server.snapshot(id)
    await server.prompt(id, prose)
    await follow(server, id, settled, { from })

    // 3. Text mentioning `[Attached file ` plus multiple real attachments with punctuation & Unicode filenames.
    const unicodeA = await upload(id, '报告 (2026): [final] — 中文.txt', 'text/plain', 'report body')
    const unicodeB = await upload(id, 'spec, "v1.0" (ok).json', 'application/json', '{"ok":true}')
    const withFiles = 'Review [Attached file format] above.\nFollow-up line stays.'
    from = await server.snapshot(id)
    await server.prompt(id, withFiles, { attachments: [unicodeA, unicodeB] })
    await follow(server, id, settled, { from })

    // 4. Short prompt + short filename so fake model's 60-char echo includes the server path prefix.
    const shortFile = await upload(id, 'a.txt', 'text/plain', 'tiny')
    from = await server.snapshot(id)
    await server.prompt(id, 'hi', { attachments: [shortFile] })
    await follow(server, id, settled, { from })

    const live = await guest.shared.session(id)
    expect(live.title).toBe('Use `[Attached file demo.txt]` here. Next line stays.')
    expect(live.messages.filter((message) => message.role === 'user')).toEqual([
      { role: 'user', text: prose },
      { role: 'user', text: withFiles },
      { role: 'user', text: 'hi' },
    ])
    const assistantReplies = live.messages.filter((message) => message.role === 'assistant').map((message) => message.text)
    expect(assistantReplies[1]).toBe(`ack: ${prose}`)
    expect(assistantReplies[2]).toContain(`ack: ${withFiles}`)
    expect(assistantReplies[3]).toBe('ack: hi\n\n[Attached file a.txt]')
    for (const message of live.messages) {
      expect(message.text).not.toContain('bangent-test-')
      expect(message.text).not.toContain(base)
      expect(message.text).not.toContain(onlyA)
      expect(message.text).not.toContain(onlyB)
      expect(message.text).not.toContain(unicodeA)
      expect(message.text).not.toContain(unicodeB)
      expect(message.text).not.toContain(shortFile)
    }

    // Saved view after stopping Pi matches live view.
    await server.pi.hosts.stop(id)
    expect(await guest.shared.session(id)).toEqual(live)
  } finally { await server.close() }
}, 30_000)

test('saved session redacts quoted server notes without truncating following text and derives auto-title safely', async () => {
  const base = tempBase()
  const server = await boot(base)
  const guest = createClient({ baseUrl: 'http://localhost', fetch: async (input, init) => server.api.fetch(new Request(input, init)) })
  try {
    const id = await server.session()
    // Simulate an owner auto-title coming from a shell command before sharing.
    server.store.forOwner(server.ownerId).prompted(id, '!cat /etc/hosts')
    await server.call('PATCH', paths.session(id), { shared: true })

    const attachmentsRoot = realpathSync(join(base, 'data', 'attachments'))
    const att1 = join(attachmentsRoot, id, '22222222-2222-4222-8222-222222222222')
    const att2 = join(attachmentsRoot, id, '33333333-3333-4333-8333-333333333333')
    const file = join(base, 'quoted.jsonl')
    const records = [
      { role: 'bashExecution', command: 'cat /etc/hosts', output: '127.0.0.1 localhost' },
      {
        role: 'user',
        content: [{ type: 'text', text: `[Attached file secret: (1).txt: ${att1} (text/plain, 5 bytes)]` }],
      },
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: `Check [Attached file example] in code\nStill here\n\n[Attached file 报告: [v2].pdf: ${att2} (application/pdf, 128 bytes)]`,
          },
        ],
      },
      {
        role: 'assistant',
        content: [
          {
            type: 'text',
            text: `Quoted [Attached file 报告: [v2].pdf: ${att2} (application/pdf, 128 bytes)] and also ${att1}.\nTrailing answer remains.\n\nDocs example: \`[Attached file sample.txt: /docs/sample (text/plain, 3 bytes)]\` stays.`,
          },
        ],
      },
    ]
    put(
      file,
      [
        { type: 'session', version: 3, id, cwd: base },
        ...records.map((message, i) => ({ type: 'message', id: String(i), parentId: i ? String(i - 1) : null, message })),
      ]
        .map((line) => JSON.stringify(line))
        .join('\n'),
    )
    server.store.setPiSessionFile(id, file)

    const saved = await guest.shared.session(id)
    expect(saved.title).toBe('Check [Attached file example] in code Still here')
    expect(saved.messages).toEqual([
      { role: 'user', text: 'Check [Attached file example] in code\nStill here' },
      {
        role: 'assistant',
        text: 'Quoted [Attached file 报告: [v2].pdf (application/pdf, 128 bytes)] and also [redacted].\nTrailing answer remains.\n\nDocs example: `[Attached file sample.txt: /docs/sample (text/plain, 3 bytes)]` stays.',
      },
    ])

    // Manual title takes precedence over auto-title.
    await server.call('PATCH', paths.session(id), { title: 'Manual Shared Title' })
    expect((await guest.shared.session(id)).title).toBe('Manual Shared Title')
  } finally { await server.close() }
}, 30_000)

test('distinguishes literal trailing attachment-note examples from real server attachments, including across clone/fork', async () => {
  const base = tempBase()
  const server = await boot(base)
  const guest = createClient({ baseUrl: 'http://localhost', fetch: async (input, init) => server.api.fetch(new Request(input, init)) })
  const upload = async (id: string, name: string, type: string, content: string) => {
    const form = new FormData()
    form.append('file', new File([new TextEncoder().encode(content)], name, { type }))
    const response = await server.app.fetch(new Request(`http://localhost/api/sessions/${id}/attachments`, { method: 'POST', body: form }))
    expect(response.status).toBe(201)
    return parseTestBody<AttachmentAnswer>(await response.text()).attachment.id
  }
  try {
    // 1. User without attachments writes a trailing full-format attachment-note example (ordinary absolute path): must stay intact.
    const literalId = await server.session()
    await server.call('PATCH', paths.session(literalId), { shared: true })
    const exampleWithProse = 'Format spec:\n\n[Attached file sample.txt: /docs/sample.txt (text/plain, 12 bytes)]'
    let from = await server.snapshot(literalId)
    await server.prompt(literalId, exampleWithProse)
    await follow(server, literalId, settled, { from })

    const exampleOnly = '[Attached file standalone.json: /var/docs/standalone.json (application/json, 24 bytes)]'
    from = await server.snapshot(literalId)
    await server.prompt(literalId, exampleOnly)
    await follow(server, literalId, settled, { from })

    const literalLive = await guest.shared.session(literalId)
    expect(literalLive.messages.filter((message) => message.role === 'user')).toEqual([
      { role: 'user', text: exampleWithProse },
      { role: 'user', text: exampleOnly },
    ])
    await server.pi.hosts.stop(literalId)
    expect(await guest.shared.session(literalId)).toEqual(literalLive)

    // 2. Source session has a trailing example PLUS a real uploaded attachment; clone inherits the source session's attachment path.
    const sourceId = await server.session()
    const realAttId = await upload(sourceId, 'real-secret.txt', 'text/plain', 'top secret')
    from = await server.snapshot(sourceId)
    await server.prompt(sourceId, exampleWithProse, { attachments: [realAttId] })
    await follow(server, sourceId, settled, { from })

    const cloned = await server.call<{ session: { id: string } }>('POST', `/api/sessions/${sourceId}/clone`)
    expect(cloned.status).toBe(201)
    const clonedId = cloned.body.session.id
    await server.call('PATCH', paths.session(clonedId), { shared: true })

    // Even if the source session is deleted, the cloned session still strips & redacts the inherited server attachment path.
    await server.call('DELETE', paths.session(sourceId))

    const clonedLive = await guest.shared.session(clonedId)
    expect(clonedLive.messages.filter((message) => message.role === 'user')).toEqual([
      { role: 'user', text: exampleWithProse },
    ])
    for (const message of clonedLive.messages) {
      expect(message.text).not.toContain('bangent-test-')
      expect(message.text).not.toContain(realAttId)
      expect(message.text).not.toContain(sourceId)
    }

    await server.pi.hosts.stop(clonedId)
    expect(await guest.shared.session(clonedId)).toEqual(clonedLive)

    // 3. Assistant quoting a real attachment path from another (source) session in saved history is redacted while ordinary examples remain.
    const attachmentsRoot = realpathSync(join(base, 'data', 'attachments'))
    const inheritedPath = join(attachmentsRoot, sourceId, realAttId)
    const file = join(base, 'cloned-quoted.jsonl')
    const records = [
      {
        role: 'user',
        content: [{ type: 'text', text: `${exampleWithProse}\n\n[Attached file real-secret.txt: ${inheritedPath} (text/plain, 10 bytes)]` }],
      },
      {
        role: 'assistant',
        content: [
          {
            type: 'text',
            text: `Saw [Attached file real-secret.txt: ${inheritedPath} (text/plain, 10 bytes)] and raw ${inheritedPath}.\nLiteral [Attached file sample.txt: /docs/sample.txt (text/plain, 12 bytes)] stays.`,
          },
        ],
      },
    ]
    put(
      file,
      [
        { type: 'session', version: 3, id: clonedId, cwd: base },
        ...records.map((message, i) => ({ type: 'message', id: String(i), parentId: i ? String(i - 1) : null, message })),
      ]
        .map((line) => JSON.stringify(line))
        .join('\n'),
    )
    server.store.setPiSessionFile(clonedId, file)

    const savedCloned = await guest.shared.session(clonedId)
    expect(savedCloned.messages).toEqual([
      { role: 'user', text: exampleWithProse },
      {
        role: 'assistant',
        text: 'Saw [Attached file real-secret.txt (text/plain, 10 bytes)] and raw [redacted].\nLiteral [Attached file sample.txt: /docs/sample.txt (text/plain, 12 bytes)] stays.',
      },
    ])
  } finally { await server.close() }
}, 30_000)

test('preserves paths that only share a string prefix with attachmentsRoot', async () => {
  const base = tempBase()
  const server = await boot(base)
  const guest = createClient({ baseUrl: 'http://localhost', fetch: async (input, init) => server.api.fetch(new Request(input, init)) })
  try {
    const id = await server.session()
    await server.call('PATCH', paths.session(id), { shared: true })
    const attachmentsRoot = realpathSync(join(base, 'data', 'attachments'))
    const prefixProse = [
      `Compare ${attachmentsRoot}-demo and ${attachmentsRoot}-demo/file.txt`,
      `Also ${attachmentsRoot}.bak, ${attachmentsRoot}_copy, and /other${attachmentsRoot}.`,
      '',
      `[Attached file demo.txt: ${attachmentsRoot}-demo/demo.txt (text/plain, 12 bytes)]`,
    ].join('\n')

    const from = await server.snapshot(id)
    await server.prompt(id, prefixProse)
    await follow(server, id, settled, { from })

    const live = await guest.shared.session(id)
    expect(live.messages[0]).toEqual({ role: 'user', text: prefixProse })
    expect(live.messages[0]?.text).not.toContain('[redacted]')

    await server.pi.hosts.stop(id)
    const saved = await guest.shared.session(id)
    expect(saved).toEqual(live)

    // Saved message mixing a prefix-sharing path and an actual attachmentsRoot path redacts only the real root.
    const file = join(base, 'prefix-mix.jsonl')
    const records = [
      {
        role: 'user',
        content: [{ type: 'text', text: `Keep ${attachmentsRoot}-demo intact.` }],
      },
      {
        role: 'assistant',
        content: [{ type: 'text', text: `Keep ${attachmentsRoot}-demo/a.txt and hide ${attachmentsRoot} and ${attachmentsRoot}/s1/file.txt.` }],
      },
    ]
    put(
      file,
      [
        { type: 'session', version: 3, id, cwd: base },
        ...records.map((message, i) => ({ type: 'message', id: String(i), parentId: i ? String(i - 1) : null, message })),
      ]
        .map((line) => JSON.stringify(line))
        .join('\n'),
    )
    server.store.setPiSessionFile(id, file)

    expect((await guest.shared.session(id)).messages).toEqual([
      { role: 'user', text: `Keep ${attachmentsRoot}-demo intact.` },
      { role: 'assistant', text: `Keep ${attachmentsRoot}-demo/a.txt and hide [redacted] and [redacted].` },
    ])
  } finally { await server.close() }
}, 30_000)

test('redacts persisted real attachment notes and paths after attachmentsRoot migration while preserving ordinary examples', async () => {
  const base = tempBase()
  const oldRoot = join(base, 'old-attachments')
  const newRoot = join(base, 'new-attachments')
  const literalExample = 'Spec:\n\n[Attached file sample.txt: /docs/sample.txt (text/plain, 12 bytes)]'
  const fakeUuidExample = 'Fake:\n\n[Attached file fake.txt: /legacy/attachments/sess_fake/99999999-9999-4999-8999-999999999999 (text/plain, 8 bytes)]'

  let realId = ''
  let literalId = ''
  let realAttId = ''
  let oldStoredPath = ''

  const server1 = await boot(base, { attachmentsRoot: oldRoot })
  try {
    realId = await server1.session()
    await server1.call('PATCH', paths.session(realId), { shared: true })
    const form = new FormData()
    form.append('file', new File([new TextEncoder().encode('migrated secret')], 'migrated.txt', { type: 'text/plain' }))
    const uploaded = await server1.app.fetch(new Request(`http://localhost/api/sessions/${realId}/attachments`, { method: 'POST', body: form }))
    expect(uploaded.status).toBe(201)
    realAttId = parseTestBody<AttachmentAnswer>(await uploaded.text()).attachment.id
    oldStoredPath = join(realpathSync(oldRoot), realId, realAttId)

    let from = await server1.snapshot(realId)
    await server1.prompt(realId, literalExample, { attachments: [realAttId] })
    await follow(server1, realId, settled, { from })

    literalId = await server1.session()
    await server1.call('PATCH', paths.session(literalId), { shared: true })
    from = await server1.snapshot(literalId)
    await server1.prompt(literalId, fakeUuidExample)
    await follow(server1, literalId, settled, { from })
  } finally { await server1.close() }

  // Admin changes attachmentsRoot on restart; persisted transcripts still reference oldRoot paths.
  const server2 = await boot(base, { attachmentsRoot: newRoot })
  const guest = createClient({ baseUrl: 'http://localhost', fetch: async (input, init) => server2.api.fetch(new Request(input, init)) })
  try {
    const migrated = await guest.shared.session(realId)
    expect(migrated.messages.filter((message) => message.role === 'user')).toEqual([
      { role: 'user', text: literalExample },
    ])
    for (const message of migrated.messages) {
      expect(message.text).not.toContain('old-attachments')
      expect(message.text).not.toContain(realAttId)
      expect(message.text).not.toContain(oldStoredPath)
    }

    // Ordinary session without real attachment records keeps its literal example intact.
    const ordinary = await guest.shared.session(literalId)
    expect(ordinary.messages.filter((message) => message.role === 'user')).toEqual([
      { role: 'user', text: fakeUuidExample },
    ])

    // Assistant quoting the old-root attachment note and bare path in saved history is also redacted.
    const file = join(base, 'migrated-quoted.jsonl')
    const records = [
      {
        role: 'user',
        content: [{ type: 'text', text: `${literalExample}\n\n[Attached file migrated.txt: ${oldStoredPath} (text/plain, 15 bytes)]` }],
      },
      {
        role: 'assistant',
        content: [
          {
            type: 'text',
            text: `Quoted [Attached file migrated.txt: ${oldStoredPath} (text/plain, 15 bytes)] and bare ${oldStoredPath}.\nExample [Attached file sample.txt: /docs/sample.txt (text/plain, 12 bytes)] stays.`,
          },
        ],
      },
    ]
    put(
      file,
      [
        { type: 'session', version: 3, id: realId, cwd: base },
        ...records.map((message, i) => ({ type: 'message', id: String(i), parentId: i ? String(i - 1) : null, message })),
      ]
        .map((line) => JSON.stringify(line))
        .join('\n'),
    )
    server2.store.setPiSessionFile(realId, file)

    expect((await guest.shared.session(realId)).messages).toEqual([
      { role: 'user', text: literalExample },
      {
        role: 'assistant',
        text: 'Quoted [Attached file migrated.txt (text/plain, 15 bytes)] and bare [redacted].\nExample [Attached file sample.txt: /docs/sample.txt (text/plain, 12 bytes)] stays.',
      },
    ])

    // A colon-prefixed public path earlier on the same line never spans across prose into a later migrated attachment path.
    const spannedFile = join(base, 'migrated-spanned.jsonl')
    const spannedRecords = [
      {
        role: 'assistant',
        content: [{ type: 'text', text: `On this server: /docs/notes. Keep this sentence; ${oldStoredPath} (text/plain, 15 bytes)] here.` }],
      },
    ]
    put(
      spannedFile,
      [
        { type: 'session', version: 3, id: realId, cwd: base },
        ...spannedRecords.map((message, i) => ({ type: 'message', id: String(i), parentId: i ? String(i - 1) : null, message })),
      ]
        .map((line) => JSON.stringify(line))
        .join('\n'),
    )
    server2.store.setPiSessionFile(realId, spannedFile)

    expect((await guest.shared.session(realId)).messages).toEqual([
      { role: 'assistant', text: 'On this server: /docs/notes. Keep this sentence; [redacted] (text/plain, 15 bytes)] here.' },
    ])
  } finally { await server2.close() }
}, 30_000)

test('redacts private root path before an example attachment note without spanning across intervening prose', async () => {
  const base = tempBase()
  const root = join(base, 'work', 'attachments')
  const server = await boot(base, { attachmentsRoot: root })
  const guest = createClient({ baseUrl: 'http://localhost', fetch: async (input, init) => server.api.fetch(new Request(input, init)) })
  try {
    const id = await server.session()
    await server.call('PATCH', paths.session(id), { shared: true })
    const attachmentsRoot = realpathSync(root)
    const realStoredPath = join(attachmentsRoot, id, '22222222-2222-4222-8222-222222222222')
    const file = join(base, 'prose-before-example.jsonl')
    const records = [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: `On this server: ${attachmentsRoot}/notes. Keep this sentence; the docs show [Attached file demo.txt: /docs/sample (text/plain, 3 bytes)] here.`,
          },
        ],
      },
      {
        role: 'assistant',
        content: [
          {
            type: 'text',
            text: `On this server: ${realStoredPath}. Keep this sentence; the docs show [Attached file demo.txt: /docs/sample (text/plain, 3 bytes)] here.`,
          },
        ],
      },
    ]
    put(
      file,
      [
        { type: 'session', version: 3, id, cwd: base },
        ...records.map((message, i) => ({ type: 'message', id: String(i), parentId: i ? String(i - 1) : null, message })),
      ]
        .map((line) => JSON.stringify(line))
        .join('\n'),
    )
    server.store.setPiSessionFile(id, file)

    expect((await guest.shared.session(id)).messages).toEqual([
      {
        role: 'user',
        text: 'On this server: [redacted]. Keep this sentence; the docs show [Attached file demo.txt: /docs/sample (text/plain, 3 bytes)] here.',
      },
      {
        role: 'assistant',
        text: 'On this server: [redacted]. Keep this sentence; the docs show [Attached file demo.txt: /docs/sample (text/plain, 3 bytes)] here.',
      },
    ])
  } finally { await server.close() }
}, 30_000)
