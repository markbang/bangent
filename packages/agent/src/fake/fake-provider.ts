import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

/** The stub model as a Pi provider: an OpenAI-compatible endpoint on `baseUrl`, with one model, `fake/fake-1`. */
export function fakeProvider(baseUrl: string) {
  return (pi: ExtensionAPI) => {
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
          contextWindow: 128_000,
          maxTokens: 4096,
        },
      ],
    })
  }
}

/** The same, as an extension file for `pi -e` (`scripts/pi-rpc-capture.ts`), with the endpoint in `PI_RPC_FAKE_BASE_URL`. */
export default function (pi: ExtensionAPI) {
  const baseUrl = process.env.PI_RPC_FAKE_BASE_URL
  if (!baseUrl) {throw new Error('PI_RPC_FAKE_BASE_URL is not set')}
  fakeProvider(baseUrl)(pi)
}
