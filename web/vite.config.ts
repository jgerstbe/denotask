import react from '@vitejs/plugin-react';
import { defineConfig, lazyPlugins } from 'vite-plus';

// Admin server (serves the admin API and proxies /ws + /logs to the core runtime).
const ADMIN_TARGET = process.env.DENOTASK_ADMIN_URL ?? 'http://127.0.0.1:4506';

export default defineConfig({
  server: {
    proxy: {
      '/api': { target: ADMIN_TARGET, changeOrigin: true },
      '/ws': { target: ADMIN_TARGET, changeOrigin: true, ws: true },
      '/logs': { target: ADMIN_TARGET, changeOrigin: true, ws: true },
    },
  },
  build: {
    outDir: 'dist',
    // Monaco is large by nature; it is split into its own lazy chunk.
    chunkSizeWarningLimit: 4096,
  },
  test: {
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
  },
  fmt: {
    singleQuote: true,
    semi: true,
    printWidth: 100,
    ignorePatterns: ['dist/**', 'pnpm-lock.yaml'],
  },
  lint: {
    plugins: ['react', 'typescript', 'oxc'],
    ignorePatterns: ['dist/**'],
    rules: {
      'react/rules-of-hooks': 'error',
      'react/only-export-components': ['warn', { allowConstantExport: true }],
      'vite-plus/prefer-vite-plus-imports': 'error',
    },
    options: {
      typeAware: true,
      typeCheck: true,
    },
    jsPlugins: [{ name: 'vite-plus', specifier: 'vite-plus/oxlint-plugin' }],
  },
  plugins: lazyPlugins(() => [react()]),
});
