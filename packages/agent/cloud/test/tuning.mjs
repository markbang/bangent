import { Response } from 'miniflare'
import { reply } from './providers.mjs'

const providers = [{
  id: 'lab', name: 'Lab', api: 'openai-responses', models: ['new/model', 'gpt-5.1'],
  apiKey: 'sk-fixture-custom', headers: {}, baseUrl: 'https://lab.invalid/v1',
}]
const levels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const calls = []
export async function tuningFixture(request) {
  const url = new URL(request.url)
  const builtin = url.origin === 'https://api.openai.com'
  const credential = builtin ? 'sk-fixture-only' : 'sk-fixture-custom'
  if ((!builtin && url.origin !== 'https://lab.invalid') || url.pathname !== '/v1/responses' ||
      request.headers.get('authorization') !== `Bearer ${credential}`) {return new Response(null, { status: 403 })}
  const body = await request.json()
  const payload = JSON.stringify(body)
  const resources = ['GLOBAL-resource-fixture', 'LOCAL-resource-fixture', 'A skill description'].every(value => payload.includes(value)) && !payload.includes('HIDDEN-skill-body')
  calls.push({ builtin, resources, model: body.model, effort: body.reasoning?.effort, max: body.max_output_tokens, tools: !!body.tools?.length })
  return reply('openai-responses', 'OK', { input_tokens: 2048, output_tokens: 16, total_tokens: 2064 })
}

export async function tuningChecks({ send, json, check, until, answer, restart }) {
  const path = '/api/sessions/tuned'
  const configure = (overrides, thinking) => json('/configure', { providers, overrides, thinking })
  const prompt = async (chat = path, text = 'check') => {
    const count = calls.length
    await json(`${chat}/prompt`, { text })
    const page = await until(() => json(chat), page => !page.view.running && !page.view.compacting)
    check(calls.length > count && answer(page) === 'OK', `expected a Responses request from ${chat}`)
    return calls.at(-1)
  }
  const known = { provider: 'lab', id: 'gpt-5.1' }
  const builtin = { provider: 'openai', id: 'gpt-5.1' }
  const overrides = {
    'lab/new/model': { thinkingLevels: levels, contextWindow: 96_000, maxTokens: 333 },
    'lab/gpt-5.1': { thinkingLevels: ['off', 'low', 'xhigh'], contextWindow: 64_000, maxTokens: 222 },
    'openai/gpt-5.1': { thinkingLevel: 'low' },
  }
  await configure(overrides)
  const catalog = await json('/catalog', { providers, overrides })
  const choices = (await json(`${path}/models`)).models
  check(JSON.stringify(choices) === JSON.stringify(catalog), 'RPC catalog and runtime agree')
  const find = key => choices.find(model => `${model.provider}/${model.id}` === key)
  const custom = find('lab/new/model')
  check(custom.thinkingLevels.join() === levels.join() && custom.thinkingLevel === 'medium' && custom.contextWindow === 96_000 && custom.maxTokens === 333, 'unknown reasoning model')
  check(find('lab/gpt-5.1').thinkingLevel === 'xhigh' && find('openai/gpt-5.1').thinkingLevel === 'low' &&
    find('openai/gpt-5.1').contextWindow !== 64_000 && find('openai/gpt-5-pro').thinkingLevel === 'high', 'per-provider defaults, including Pi clamp')
  check((await json(path)).view.state.thinkingLevel === 'medium', 'visible reasoning default')
  for (const level of levels) {
    await json(`${path}/thinking`, { level })
    const call = await prompt()
    check(call.model === custom.id && call.max === 333 && call.effort === (level === 'off' ? 'none' : level), `wire level ${level}: ${JSON.stringify(call)}`)
  }
  const stats = await json(`${path}/stats`)
  check(stats.tokens.total === 2064 * levels.length && stats.contextUsage.tokens === 2064 && stats.contextUsage.contextWindow === 96_000 &&
    stats.contextUsage.percent === 2064 / 96_000 * 100, 'latest context usage, not lifetime spend')
  process.stdout.write('workerd: catalog isolation, all seven thinking levels and measured context usage OK\n')

  const saved = await json(`${path}/backup`)
  await configure({ 'lab/new/model': { thinkingLevels: levels, thinkingLevel: 'minimal', maxTokens: 444 } })
  const kept = await prompt()
  check(kept.effort === 'max' && kept.max === 444, 'valid chat choice survives default change')
  check((await prompt('/api/sessions/fresh')).effort === 'minimal', 'new default sent')
  await restart()
  check((await prompt()).effort === 'max', 'valid chat choice survives cold start')
  await configure({ ...overrides, 'lab/new/model': { thinkingLevels: ['low', 'high'], maxTokens: 99 } })
  check((await send(`${path}/thinking`, { level: 'max' })).status === 400, 'unsupported explicit choice rejected')
  check((await prompt()).effort === 'high', 'stale choice replaced by clamped default')
  await json('/api/sessions/restored/restore', saved)
  check((await prompt('/api/sessions/restored')).effort === 'high', 'stale archive choice repaired')
  check((await json(`${path}/model`, known)).state.thinkingLevel === 'xhigh', 'selection uses model default')
  const native = await prompt()
  check(!native.builtin && native.effort === 'xhigh' && native.max === 222, 'known custom request')
  await json(`${path}/model`, builtin)
  const original = await prompt()
  check(original.builtin && original.effort === 'low' && original.max !== 222, 'same id, built-in default-only override')
  await configure({ 'openai/gpt-5.1': { thinkingLevels: ['off'], maxTokens: 77, contextWindow: 32_768 } })
  await restart()
  const off = await prompt()
  check(off.builtin && off.effort === 'none' && off.max === 77 && (await json(path)).view.state.thinkingLevel === 'off', 'cold off-only revision preserves native mapping')
  check((await json(`${path}/stats`)).contextUsage.contextWindow === 32_768, 'cold window update')
  await json(`${path}/summarize`, {})
  check(calls.at(-1).max === 77 && !calls.at(-1).tools, 'memory summary respects output limit')
  await configure(overrides, 'low')
  check((await prompt('/api/sessions/legacy-level')).effort === 'low', 'legacy context thinking')
  process.stdout.write('workerd: model selection, revision changes, built-in requests, restore and cold start OK\n')

  check((await prompt('/api/sessions/adapt-wire')).resources, 'global + project instructions and progressive skill loading on wire')
  const tiny = '/api/sessions/tiny'
  check((await json(`${tiny}/stats`)).contextUsage.contextWindow === 96_000, 'initial window before live resize')
  await configure({ 'lab/new/model': { thinkingLevels: ['low'], contextWindow: 4096, maxTokens: 128 } })
  const first = await prompt(tiny)
  check(first.max === 128, `usable output at 4096: ${JSON.stringify(first)}`)
  const before = calls.length
  await prompt(tiny, 'x'.repeat(3700))
  const round = calls.slice(before)
  check(round.length === 2 && !round[0].tools && round[1].tools && round.every(call => call.max === 128 && call.effort === 'low'),
    `blocking compaction and generation at 4096: ${JSON.stringify(round)}`)
  check((await json(tiny)).view.messages.some(message => message.role === 'compactionSummary'), 'Pi stored automatic summary')
  check((await json(`${tiny}/stats`)).contextUsage.contextWindow === 4096, 'small window metering')
  process.stdout.write('workerd: 4096-token window, automatic Pi compaction and output budget OK\n')
}
