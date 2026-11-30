import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './apps/web/e2e',
  testMatch: '**/*.e2e.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: true,
  reporter: 'list',
  globalSetup: './apps/web/e2e/global-setup.ts',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://127.0.0.1:3100',
    storageState: './test-results/owner-state.json',
    // A system Chromium, e.g. CHROMIUM_PATH=/usr/bin/chromium, when Playwright's own browser is not installed.
    ...(process.env.CHROMIUM_PATH && { launchOptions: { executablePath: process.env.CHROMIUM_PATH } }),
    trace: 'retain-on-failure',
  },
  webServer: {
    // `env -i`: Pi reads the server's environment, so the server gets only what the tests set up, and an empty HOME.
    command:
      'bun run build && bun apps/web/e2e/prepare.ts && env -i PATH="$PATH" HOME=/tmp/bangent-chat-ui/home PORT=3100 BANGENT_DB=/tmp/bangent-chat-ui/bangent.sqlite BANGENT_WORKSPACE_ROOT=/tmp/bangent-chat-ui/workspace BANGENT_ATTACHMENTS_ROOT=/tmp/bangent-chat-ui/attachments PI_CODING_AGENT_DIR=/tmp/bangent-chat-ui/agent BANGENT_AGENT_PORT=3102 bun start',
    url: 'http://127.0.0.1:3100/api/health',
    reuseExistingServer: false,
    timeout: 180_000,
  },
})
