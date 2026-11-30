import type { ModelRef } from '@bangent/protocol'
import type { HostExtension } from '../pi/runtime'
import { FakeProvider } from './fake-openai'
import { fakeProvider } from './fake-provider'

/** `BANGENT_PROVIDER=fake`: every Pi runs on the local stub model, offline. Pi, its tools and its sessions are real. */
export function startFakeModel() {
  const provider = new FakeProvider()
  const url = provider.start()
  return {
    extension: { name: 'bangent-fake-model', factory: fakeProvider(url) },
    model: { provider: 'fake', id: 'fake-1' },
    stop: () => provider.stop(),
  } satisfies { extension: HostExtension; model: ModelRef; stop: () => void }
}
