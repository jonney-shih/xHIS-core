import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Dev server only. The browser calls `/api/...` on its own origin and Vite
 * forwards it to `@xhis/api`, so the API needs no CORS configuration (and
 * does not get any: a wildcard CORS policy on a patient-data API is a
 * decision to make deliberately, not a dev convenience to leave on).
 * A real deployment does the same job with a reverse proxy.
 */
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': {
        target: process.env['XHIS_API_URL'] ?? 'http://127.0.0.1:3000',
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
});
