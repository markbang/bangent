import { expect, test } from 'bun:test'
import { getCurrentTools, normalizeContext } from '@earendil-works/pi-ai'
import type { AssistantMessage, Model, ToolCall } from '@earendil-works/pi-ai'
import { prepareResponsesPrompt } from '@earendil-works/pi-ai/api/openai-responses-shared'
import { ReplyDelivery } from '../src/pi/reply-delivery'

const responses = ['openai-responses', 'openai-codex-responses', 'azure-openai-responses'] as const
const answer = { kind: 'source' as const, text: 'Complete sample.' }

function request(api: typeof responses[number] = 'openai-responses') {
  const model: Model<typeof api> = {
    api, id: 'fake', name: 'fake', provider: 'fake', baseUrl: 'https://example.invalid', input: ['text'],
    reasoning: false, contextWindow: 4096, maxTokens: 1024, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }
  const delivery = new ReplyDelivery()
  const { signal } = new AbortController()
  const context = normalizeContext({ systemPrompt: 'Test', messages: [{ role: 'user', content: 'Show source.', timestamp: 1 }] })
  delivery.offer({ type: 'context_with_system', messages: context.messages }, signal)
  const { input, requestTools } = prepareResponsesPrompt(model, context, new Set(), {
    supportsMidConvoSystemMessages: true, supportsAdditionalTools: true,
  })
  const call: ToolCall = { type: 'toolCall', name: 'bangent_reply', id: 'native', arguments: answer }
  const message: AssistantMessage = {
    api, provider: model.provider, model: model.id, role: 'assistant', timestamp: 2, content: [call], stopReason: 'toolUse',
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { ...model.cost, total: 0 } },
  }
  return {
    input, requestTools, tool: { type: 'function', ...getCurrentTools(context.messages)[0] },
    receive(payload: unknown, run = signal, responseApi = message.api) {
      delivery.sent(payload)
      delivery.observe({ type: 'toolcall_end', contentIndex: 0, toolCall: call, partial: message })
      return delivery.take({ ...message, api: responseApi }, run)
    },
  }
}

test('the leading developer tool batch from Pi Responses authorizes just the current delivery', () => {
  for (const api of responses) {
    const { receive, input, requestTools } = request(api)
    expect(requestTools).toHaveLength(0)
    expect(receive({ input })).toEqual(answer)
    expect(receive({ input })).toBeNull()
  }
})

test('history, duplicate declarations and lookalike messages cannot authorize a Responses reply', () => {
  const { input, tool } = request()
  const batch = { type: 'additional_tools', role: 'developer', tools: [tool] }
  for (const payload of [
    { input: [input[1], batch] }, { input: [batch, ...input] }, { input: [batch], tools: [tool] },
    { input: [{ ...batch, tools: [tool, tool] }] }, { input: [{ ...batch, tools: [{ ...tool, parameters: {} }] }] },
    { input: [{ ...batch, role: 'user' }] }, { input: [{ ...batch, role: 'tool' }] },
    { input: [{ ...batch, type: 'tool_search_output' }] }, { input: [{ ...batch, tools: [{ ...tool, type: 'custom' }] }] },
    { input: [{ role: 'user', content: JSON.stringify(batch) }] }, { input: [{ type: 'function_call_output', output: batch }] },
  ]) {expect(request().receive(payload)).toBeNull()}
  expect(request().receive({ input }, new AbortController().signal)).toBeNull()
  expect(request().receive({ input }, undefined, 'openai-completions')).toBeNull()
  const unrelated = { ...batch, tools: [{ ...tool, name: 'other' }] }
  expect(request().receive({ input: [...input, unrelated] })).toEqual(answer)
  const altered = request()
  Object.assign(altered.tool.parameters, { required: [] })
  expect(altered.receive({ input: [{ ...batch, tools: [altered.tool] }] })).toBeNull()
  expect(request().receive({ input })).toEqual(answer)
})
