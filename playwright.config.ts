import os from 'node:os';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import { API_URL, WEB_PORT, WEB_URL } from './e2e/support/servers';

// Browser end-to-end tests: the real SPA (vite dev server) against the real .NET API on its local
// JSON store. Run with `npm run test:e2e`; not part of `npm test`, which stays fast.
//
// Sign-in: the web is started WITHOUT the Entra settings, so it offers its existing "local
// preview" sign-in and sends no bearer token, and the API signs such requests in through its
// existing local development bypass (see e2e/start-api.mjs). No test-only code is added to the
// app, so the production build cannot contain any.
const isCI = Boolean(process.env.CI);
// Reusing a server already on the fixed ports is opt-in (RECIPE_VAULT_E2E_REUSE=1). By default a
// busy port fails the run, instead of silently testing another checkout's code (agent worktrees
// share these ports) and resetting that run's data mid-test.
const reuseServers = !isCI && process.env.RECIPE_VAULT_E2E_REUSE === '1';

export default defineConfig({
  testDir: './e2e',
  // Every test signs in as the one local dev user and resets that user's recipes first (see
  // e2e/fixtures.ts), so tests run one at a time; each is still independent of the others' order.
  fullyParallel: false,
  workers: 1,
  forbidOnly: isCI,
  // No retries: a flaky test should fail and be fixed, not be hidden by a second attempt.
  retries: 0,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: isCI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: WEB_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'node e2e/start-api.mjs',
      url: `${API_URL}/api/health`,
      // The first run compiles the API.
      timeout: 240_000,
      reuseExistingServer: reuseServers,
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        RECIPE_VAULT_E2E_API_URL: API_URL,
        RECIPE_VAULT_E2E_DATA_DIR: path.join(os.tmpdir(), 'recipe-vault-e2e'),
        // Sharing is on only when the API has an address for reports (sharing.spec.ts checks it).
        Sharing__ReportEmail: 'report@example.com',
      },
    },
    {
      command: `npx vite --host 127.0.0.1 --port ${WEB_PORT} --strictPort`,
      url: WEB_URL,
      timeout: 60_000,
      reuseExistingServer: reuseServers,
      env: {
        RECIPE_VAULT_DEV_API_TARGET: API_URL,
        // Set (empty) so a developer's .env cannot switch the run to Microsoft sign-in: Vite
        // never lets a .env file override a variable that is already in the environment.
        VITE_ENTRA_CLIENT_ID: '',
        VITE_ENTRA_AUTHORITY: '',
        VITE_ENTRA_KNOWN_AUTHORITY: '',
        VITE_ENTRA_API_SCOPE: '',
        VITE_API_BASE_URL: '',
      },
    },
  ],
});
