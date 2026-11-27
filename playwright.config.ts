import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './apps/web/e2e',
  testMatch: '**/*.e2e.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: true,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://127.0.0.1:3100',
    trace: 'retain-on-failure',
  },
  webServer: {
    command:
      'rm -rf /tmp/bangent-chat-ui.sqlite /tmp/bangent-chat-ui-attachments && bun run build && PORT=3100 BANGENT_DB=/tmp/bangent-chat-ui.sqlite BANGENT_ATTACHMENTS_ROOT=/tmp/bangent-chat-ui-attachments FAKE_DELAY_MS=30 bun apps/web/server.ts',
    url: 'http://127.0.0.1:3100',
    reuseExistingServer: false,
    timeout: 180_000,
  },
})
