import { fileURLToPath } from 'node:url';
import { defineConfig, normalizePath } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    rolldownOptions: {
      // Four pages: the app, MSAL's redirect bridge (redirect.html), which sign-in pop-ups and
      // silent renewal return to, and the script-free privacy and terms pages.
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        redirect: fileURLToPath(new URL('./redirect.html', import.meta.url)),
        privacy: fileURLToPath(new URL('./privacy.html', import.meta.url)),
        terms: fileURLToPath(new URL('./terms.html', import.meta.url)),
      },
    },
  },
  server: {
    port: 5173,
    // The .NET API (server/) is not part of the frontend. Watching it made the dev server
    // crash with EBUSY when the API rewrote its local data file, and rebuild churn in bin/obj
    // is wasted work. .claude/worktrees can hold many copies of the repo: watching 16 of them held
    // the first page back by about 15 seconds. Only this checkout's own .claude is meant: a pattern
    // for any .claude would also match every file of a dev server that runs inside a worktree.
    watch: {
      ignored: ['**/server/**', `${normalizePath(import.meta.dirname)}/.claude/**`],
    },
    proxy: {
      '/api': {
        // The E2E run (playwright.config.ts) starts its own API on another port, so it never
        // touches the API, or the data, of a developer's running `npm run dev`. Dev server only:
        // the production build has no proxy.
        target: process.env.RECIPE_VAULT_DEV_API_TARGET || 'http://127.0.0.1:7071',
        changeOrigin: true,
      },
    },
  },
});
