import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import { proxyGuard, proxyVerdict } from './proxy-guard.ts';

// The server's /api requires a Bearer token. The token is never sent to the browser: the dev/preview proxy adds the header
// to requests it forwards to the server (EventSource included) — and only to requests from the Studio page itself
// (proxy-guard.ts rejects the rest before they reach the proxy). That makes this port as powerful as the token: keep it
// on loopback (no --host).
//  Value: env ACTIONGATE_API_TOKEN, else apps/server/.env in the same checkout (one place to manage it). A server
//  without a token (no auth) gets no header.
const readServerEnv = (key: string): string => {
  if (process.env[key]) return process.env[key] as string;
  const p = fileURLToPath(new URL('../server/.env', import.meta.url));
  if (!existsSync(p)) return '';
  const m = readFileSync(p, 'utf8').split('\n').map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/)).find((x) => x && x[1] === key);
  return m ? m[2] : '';
};
const apiToken = readServerEnv('ACTIONGATE_API_TOKEN');

export default defineConfig({
  plugins: [proxyGuard('/api'), react(), tailwindcss()],
  // Consume the workspace UI package from source (no build step); hosts that install the published package use its dist
  resolve: { alias: { '@cosmo-loop/action-gate-ui': fileURLToPath(new URL('../../packages/ui/src/index.ts', import.meta.url)) } },
  server: {
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8790',
        changeOrigin: true,
        // decided per request, not as a static header: whatever reaches the proxy is re-checked, and a browser-supplied
        // Authorization header is never passed through
        configure: (proxy) => proxy.on('proxyReq', (proxyReq, req) => {
          proxyReq.removeHeader('authorization');
          if (apiToken && proxyVerdict(req).ok) proxyReq.setHeader('authorization', `Bearer ${apiToken}`);
        }),
      },
    },
  },
});
