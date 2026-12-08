// The Vite dev proxy for the reference host. The host accepts a POST only from its own origin (host/server.mjs, originAllowed), and a
//  browser on the dev server sends the dev server's origin. The proxy speaks for exactly that page: when the request reached the dev
//  server on a loopback name and its Origin is the dev server itself, the Origin is rewritten to the host's. Any other Origin (another
//  site, another local port) is passed through unchanged, so the host still refuses it.
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** @param {string} target the reference host, e.g. http://127.0.0.1:8800 */
export function devProxy(target) {
  return {
    target,
    changeOrigin: true,
    configure(proxy) {
      proxy.on('proxyReq', (proxyReq, req) => {
        const o = req.headers.origin; if (!o) return;
        let u; try { u = new URL(o); } catch { return; }
        if (u.protocol === 'http:' && LOOPBACK.has(u.hostname) && Number(u.port || 80) === req.socket.localPort) proxyReq.setHeader('origin', new URL(target).origin);
      });
    },
  };
}
