import { join } from 'node:path'
import type { PiLaunch } from '../pi/process'
import { FakeProvider } from './fake-openai'

/** `BANGENT_PROVIDER=fake`: every Pi runs on the local stub model, offline. Pi, its tools and its sessions are real. */
export function startFakeModel(): { launch: PiLaunch; stop: () => void } {
  const provider = new FakeProvider()
  const url = provider.start()
  return {
    launch: {
      args: ['--offline', '-e', join(import.meta.dir, 'fake-provider.ts'), '--provider', 'fake', '--model', 'fake-1'],
      env: { PI_RPC_FAKE_BASE_URL: url },
    },
    stop: () => provider.stop(),
  }
}
