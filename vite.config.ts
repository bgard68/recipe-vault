import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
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
