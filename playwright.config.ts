import { defineConfig } from '@playwright/test';

const port = Number(process.env.AGORA_TEST_PORT ?? 4312);
export default defineConfig({
  testDir: './tests',
  testMatch: '*.spec.ts',
  workers: 1,
  timeout: 30000,
  use: {
    baseURL: 'http://127.0.0.1:' + port,
    launchOptions: {
      executablePath: process.env.AGORA_CHROMIUM_PATH,
      args: ['--no-sandbox'],
    },
    viewport: { width: 1366, height: 768 },
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node dist/server/index.js',
    url: 'http://127.0.0.1:' + port + '/api/health',
    env: { PORT: String(port), AGORA_DB: ':memory:', AGORA_HOST: '127.0.0.1', AGORA_ACCESS_TOKEN: '', AGORA_NO_DEMO: '0' },
    reuseExistingServer: false,
  },
});
