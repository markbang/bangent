import { Response } from 'miniflare'

const providers = [
  ['openai-responses', 'gpt-5.1', 'v1/responses'],
  ['openai-completions', 'gpt-4o', 'v1/chat/completions'],
  ['anthropic-messages', 'claude-sonnet-4-5', 'v1/messages'],
  ['google-generative-ai', 'gemini-2.5-flash', 'v1beta/models/gemini-2.5-flash:streamGenerateContent'],
].map(([api, model, path], index) => ({
  id: `custom-${index}`, name: `Gateway ${index}`, api, models: [model, 'another'],
  apiKey: `test-only-credential-${index}`, headers: { 'x-tenant': 'private-tenant-value' },
  baseUrl: `https://gateway.invalid/p${index}/${path.split('/')[0]}`, path: `/p${index}/${path}`,
}))
const privateData = /test-only-credential|private-tenant-value|gateway\.invalid|x-tenant/i
const safe = value => !privateData.test(JSON.stringify(value))
const calls = []
let mode = 'normal'
const events = rows => new Response(rows.map(row => `${row.type ? `event: ${row.type}\n` : ''}data: ${JSON.stringify(row)}\n\n`).join(''), {
  headers: { 'content-type': 'text/event-stream' },
})

export function reply(api, text, usage) {
  if (api === 'openai-responses') {
    const item = { id: 'msg_1', type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }
    return events([
      { type: 'response.created', response: { id: 'resp_1' } },
      { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [] } },
      { type: 'response.output_text.delta', output_index: 0, delta: text },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { id: 'resp_1', status: 'completed', output: [item], usage } },
    ])
  }
  if (api === 'openai-completions') {
    const tool = { index: 0, id: 'call_1', type: 'function', function: { name: 'ask', arguments: '{"question":"Proceed?","options":["yes","no"]}' } }
    const ask = mode === 'ask'
    mode = 'normal'
    return events([{ id: 'chatcmpl_1', choices: [{ index: 0, delta: ask ? { tool_calls: [tool] } : { content: text }, finish_reason: ask ? 'tool_calls' : 'stop' }] }])
  }
  if (api === 'anthropic-messages') {
    return events([
      { type: 'message_start', message: { id: 'msg_1', role: 'assistant', type: 'message', content: [], usage: { input_tokens: 5, output_tokens: 0 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } },
      { type: 'message_stop' },
    ])
  }
  return events([{ candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }] }])
}

export async function providerFixture(request) {
  const url = new URL(request.url)
  if (url.origin !== 'https://gateway.invalid') {
    calls.push({ valid: false })
    return new Response(null, { status: 403 })
  }
  const row = providers.find(p => p.path === url.pathname)
  const body = await request.json()
  const payload = JSON.stringify(body)
  const gemini = row?.api === 'google-generative-ai'
  const auth = gemini ? request.headers.get('x-goog-api-key') : row?.api === 'anthropic-messages'
    ? request.headers.get('x-api-key') : /^Bearer (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1]
  const valid = row && !url.searchParams.has('key') && !privateData.test(url.search + payload) &&
    request.headers.get('x-tenant') === 'private-tenant-value' && (gemini ? url.searchParams.get('alt') === 'sse' : body.model === row.models[0] && body.stream) &&
    (row.api !== 'anthropic-messages' || request.headers.get('anthropic-version') === '2023-06-01')
  calls.push({ valid, id: row?.id, authorized: auth === row?.apiKey, rotated: auth === 'test-only-credential-rotated', tools: !!body.tools?.length,
    effort: body.reasoning?.effort ?? body.reasoning_effort, maxTokens: body.max_completion_tokens ?? body.max_tokens ?? body.generationConfig?.maxOutputTokens,
    budget: body.thinking?.budget_tokens ?? body.generationConfig?.thinkingConfig?.thinkingBudget,
    probe: payload.includes('Reply OK.') && !/remember this|private memory excerpt|project brief/.test(payload), summary: payload.includes('private memory excerpt') })
  if (!valid) {return new Response(null, { status: 400 })}
  const echo = `${auth} x-tenant ${request.headers.get('x-tenant')}`
  if (mode === 'redirect') {return Response.redirect('https://outside.invalid/', 307)}
  if (mode === 'http-error') {return Response.json({ error: { message: echo } }, { status: 401 })}
  if (mode === 'stream-error') {return events([{ error: { message: echo } }])}
  return reply(row.api, `Received ${row.api}`)
}

export async function providerChecks({ send, json, check, until, answer, restart }) {
  const path = '/api/sessions/existing'
  const prompt = () => json(`${path}/prompt`, { text: 'check' })
  const settled = () => until(() => json(path), page => !page.view.running)
  const select = p => json(`${path}/model`, { provider: p.id, id: p.models[0] })
  check(!(await json(`${path}/choices`)).models.length, 'history accessible with no providers')
  await json('/configure', providers)
  const catalog = await json('/catalog', providers)
  const choices = (await json(`${path}/choices`)).models
  check(JSON.stringify(choices) === JSON.stringify(catalog) && safe(choices) && choices[0].providerName === 'Gateway 0' && choices[0].name === 'GPT-5.1' &&
    choices[0].thinkingLevels.includes('high') && choices[1].name === 'another', 'safe custom catalog with built-in reasoning metadata')
  check((await json('/rail')).reads === 1, 'one private RPC per revision')
  for (const p of providers) {
    const before = calls.length
    check(await json('/probe', p), `probe ${p.api}: ${JSON.stringify(calls.at(-1))}`)
    check(calls.length === before + 1 && calls.at(-1).probe && !calls.at(-1).tools && calls.at(-1).authorized, `private probe ${p.api}`)
    await select(p)
    if (p.api === 'openai-responses') {await json(`${path}/thinking`, { level: 'high' })}
    await prompt()
    const page = await settled()
    if (p.api === 'openai-responses') {check(calls.at(-1).effort === 'high', 'custom reasoning effort sent')}
    check(answer(page) === `Received ${p.api}` && calls.at(-1).tools && calls.at(-1).authorized, `chat ${p.api}: ${JSON.stringify(calls.at(-1))}`)
  }
  check((await json('/rail')).reads === 1, 'cached credentials')
  process.stdout.write('workerd: four Pi streaming protocols, private probes and model choices OK\n')
  const fresh = '/api/sessions/new'
  await json(`${fresh}/prompt`, { text: 'hello' })
  const page = await until(() => json(fresh), page => !page.view.running)
  check(answer(page) === 'Received openai-responses', 'new chat default')
  await restart()
  check((await json(`${path}/summarize`, {})) === 'Received google-generative-ai' && calls.at(-1).summary, 'cold custom summary on persisted selection')
  const overrides = {
    'custom-1/gpt-4o': { thinkingLevels: ['high'], maxTokens: 321 },
    'custom-2/claude-sonnet-4-5': { thinkingLevels: ['minimal'], maxTokens: 4096 },
    'custom-3/gemini-2.5-flash': { thinkingLevels: ['max'], maxTokens: 32_768 },
  }
  await json('/configure', { providers, overrides })
  for (const [index, budget] of [[2, 1024], [3, 24_576]]) {
    const p = providers[index]
    await select(p)
    await prompt()
    check(answer(await settled()) === `Received ${p.api}` && calls.at(-1).budget === budget && calls.at(-1).maxTokens === overrides[`${p.id}/${p.models[0]}`].maxTokens,
      `native ${p.api} thinking and output budgets: ${JSON.stringify(calls.at(-1))}`)
  }
  await select(providers[1])
  mode = 'ask'
  await prompt()
  const dialog = (await until(() => json(path), page => page.view.dialogs.length)).view.dialogs[0]
  const rotated = { ...providers[1], apiKey: 'test-only-credential-rotated', name: 'Renamed' }
  await json('/configure', { providers: [rotated], overrides: { 'custom-1/gpt-4o': { thinkingLevels: ['off'], maxTokens: 1 } } })
  check((await json(`${path}/models`)).models[0].providerName === 'Renamed', 'catalog updates during a run')
  check((await send(`${path}/prompt`, { text: 'do not queue on retired provider' })).status === 409, 'no stale credential for new prompts')
  await json(`${path}/ui/${dialog.id}`, { value: 'yes' })
  check(answer(await settled()) === 'Received openai-completions' && calls.at(-1).authorized, 'tool round kept its initial provider')
  check(calls.at(-1).effort === 'high' && calls.at(-1).maxTokens === 321, 'tool round kept its thinking and output budget')
  await prompt()
  check(answer(await settled()) === 'Received openai-completions' && calls.at(-1).rotated, 'next run uses new credential')
  check(!calls.at(-1).effort && calls.at(-1).maxTokens === 1, 'next run uses new tuning without stale reasoning')
  mode = 'ask'
  await prompt()
  const parked = (await until(() => json(path), page => page.view.dialogs.length)).view.dialogs[0]
  await json('/configure', { providers, overrides })
  await restart()
  await json(`${path}/ui/${parked.id}`, { value: 'yes' })
  check(answer(await settled()) === 'Received openai-completions' && calls.at(-1).effort === 'high' && calls.at(-1).maxTokens === 321, 'cold parked run recovers with current levels')
  const backup = await json(`${path}/backup`)
  check(safe(backup), 'no secrets in transcript')
  await json('/configure', [providers[0]])
  const count = calls.length
  const unavailable = await send(`${path}/prompt`, { text: 'blocked' })
  check(unavailable.status === 409 && (await unavailable.json()).error.code === 'model-unavailable' && await json(`${path}/summarize`, {}) === null, 'no fallback after provider deletion')
  await json('/api/sessions/clone/restore', backup)
  check((await send('/api/sessions/clone/prompt', { text: 'blocked' })).status === 409, 'restored chat does not silently change host')
  await json('/configure', [])
  await restart()
  check((await json(path)).view.messages.length && !(await json(`${path}/choices`)).models.length && calls.length === count, 'history preserved with empty catalog')
  await json('/configure', providers)
  await select(providers[1])
  process.stdout.write('workerd: cold start, summary, tools, key rotation and provider removal OK\n')
  for (const failure of ['http-error', 'stream-error', 'redirect']) {
    mode = failure
    for (const p of providers) {
      const before = calls.length
      check(!await json('/probe', p) && calls.length === before + 1, `failed probe, no retry/redirect: ${p.api} ${failure}`)
    }
    await prompt()
    check(safe(await settled()) && safe(await json(`${path}/backup`)) && safe(await json('/rail')), `no upstream error echo: ${failure}`)
  }
  const before = calls.length
  check(!await json('/probe', { ...providers[3], baseUrl: 'http://gateway.invalid/p3/v1beta' }) && calls.length === before, 'reject plain HTTP')
  check(!await json('/probe', { ...providers[3], baseUrl: `${providers[3].baseUrl}?key=invalid` }) && calls.length === before, 'reject query credentials')
  check(!await json('/probe?aborted', providers[0]) && !await json('/probe', { ...providers[2], models: [] }) && calls.length === before, 'aborted or empty probes never sent')
  process.stdout.write('workerd: credentials confined to HTTPS headers, redirects and echoed errors blocked OK\n')
}
