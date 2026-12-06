import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
import { devProxy } from './dev-proxy.mjs';

// Dev: Vite serves the UI on 8801 and proxies /api to the reference host (8800). Build: dist/ is served by the host itself.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@cosmo-loop/action-gate-ui': fileURLToPath(new URL('../../../../packages/ui/src/index.ts', import.meta.url)) } },
  server: { proxy: { '/api': devProxy(`http://127.0.0.1:${process.env.MES_PORT ?? 8800}`) } },
  build: { outDir: 'dist', emptyOutDir: true },
});
