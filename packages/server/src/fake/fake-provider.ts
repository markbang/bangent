import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

export default function (pi: ExtensionAPI) {
  const baseUrl = process.env.PI_RPC_FAKE_BASE_URL
  if (!baseUrl) throw new Error('PI_RPC_FAKE_BASE_URL is not set; bangent sets it with BANGENT_PROVIDER=fake')
  pi.registerProvider('fake', {
    name: 'Fake local provider',
    baseUrl,
    apiKey: 'local-fake-not-a-secret',
    api: 'openai-completions',
    models: [
      {
        id: 'fake-1',
        name: 'Fake 1',
        reasoning: false,
        input: ['text', 'image'],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 4096,
      },
    ],
  })
}
