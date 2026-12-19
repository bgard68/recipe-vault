import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    rolldownOptions: {
      // Two pages: the app, and MSAL's redirect bridge (redirect.html), which sign-in
      // pop-ups and silent renewal return to.
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        redirect: fileURLToPath(new URL('./redirect.html', import.meta.url)),
      },
    },
  },
  server: {
    port: 5173,
    // The .NET API (server/) is not part of the frontend. Watching it made the dev server
    // crash with EBUSY when the API rewrote its local data file, and rebuild churn in bin/obj
    // is wasted work.
    watch: {
      ignored: ['**/server/**'],
    },
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:7071',
        changeOrigin: true,
      },
    },
  },
});
