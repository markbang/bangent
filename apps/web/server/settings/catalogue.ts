/**
 * The model providers the settings page offers. Ids are Pi 1.6.1 provider ids, variables the ones Pi reads
 * (`pi docs/providers.md`), models a short list of ids `pi --list-models` prints for that provider. `fake` is the
 * server's canned provider and needs no credential.
 */

export type AuthFormId = 'api-key' | 'subscription-token'

export type AuthForm = { id: AuthFormId; label: string; variable: string }

export type CatalogueEntry = {
  id: string
  label: string
  auth: readonly AuthForm[]
  models: readonly string[]
}

const apiKey = (variable: string): AuthForm => ({ id: 'api-key', label: 'API key', variable })

export const fakeProviderId = 'fake'

export const catalogue: readonly CatalogueEntry[] = [
  {
    id: 'anthropic',
    label: 'Anthropic',
    auth: [apiKey('ANTHROPIC_API_KEY'), { id: 'subscription-token', label: 'Subscription token', variable: 'ANTHROPIC_OAUTH_TOKEN' }],
    models: ['claude-sonnet-4-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'],
  },
  { id: 'openai', label: 'OpenAI', auth: [apiKey('OPENAI_API_KEY')], models: ['gpt-5.5', 'gpt-5.4-mini', 'gpt-6-sol'] },
  { id: 'google', label: 'Google Gemini', auth: [apiKey('GEMINI_API_KEY')], models: ['gemini-3.5-flash', 'gemini-3.1-pro-preview', 'gemini-2.5-pro'] },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    auth: [apiKey('OPENROUTER_API_KEY')],
    models: ['anthropic/claude-sonnet-5.5', 'openai/gpt-5.5', 'google/gemini-3.5-flash', 'deepseek/deepseek-v4-pro'],
  },
  { id: 'deepseek', label: 'DeepSeek', auth: [apiKey('DEEPSEEK_API_KEY')], models: ['deepseek-v4-pro', 'deepseek-flash'] },
  { id: fakeProviderId, label: 'Fake', auth: [], models: [] },
]

export function catalogueEntry(id: string): CatalogueEntry | undefined {
  return catalogue.find((entry) => entry.id === id)
}
