import { defineConfig } from 'vitest/config';

export default defineConfig({
  // esbuild's own JSX transform is enough for tests; the React plugin is
  // only needed by the dev server and the production build.
  esbuild: { jsx: 'automatic' },
  test: {
    environment: 'jsdom',
    setupFiles: ['tests/setup.ts'],
    include: ['tests/**/*.test.{ts,tsx}'],
  },
});
