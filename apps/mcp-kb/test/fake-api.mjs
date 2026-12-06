/**
 * A stand-in for the ActionGate server's read-only /api/kb routes, so the MCP server can be exercised
 * without a knowledge root, a database or the real server. It mirrors the server's filter semantics
 * (grade is an exact match, domain is a comma list, nodes are sorted by id before `limit`).
 */
import { createServer } from 'node:http';

const node = (domain, id, grade, type, extra = {}) => ({
  id, domain, grade, type, tier: 'docs', title: extra.title ?? id, stale: false, links: [], body: extra.body ?? `body of ${id}`,
  provenance: { sourceId: 'src', unitKey: id, method: grade === 'DRAFT' ? 'llm' : 'deterministic' }, updatedAt: '2000-01-01T00:00:00Z',
});

export function fixtureNodes() {
  const nodes = [];
  // Many verified sections sort before the one verified document — the session map must not lose the document.
  for (let i = 0; i < 450; i++) nodes.push(node('demo', `aaa/section/s${String(i).padStart(3, '0')}`, 'VERIFIED', 'section'));
  nodes.push(node('demo', 'zeta/doc/important', 'VERIFIED', 'doc', { title: 'Order status transition rules' }));
  nodes.push(node('demo', 'demo/doc/alpha', 'VERIFIED', 'doc', { title: 'Order status transition' }));
  nodes.push(node('demo', 'demo/doc/beta', 'DRAFT', 'doc', { title: 'Order status transition (draft)' }));
  nodes.push(node('demo', 'demo/doc/gamma', 'DICTIONARY', 'doc', { title: 'Order status transition glossary' }));
  nodes.push(node('demo', 'demo/doc/delta', 'INFERRED', 'doc', { title: 'Order status transition inferred' }));
  nodes.push(node('demo', 'demo/doc/big', 'VERIFIED', 'doc', { title: 'Big node', body: `# Big node\n${'x'.repeat(100_000)}\nTAIL-MARKER` }));
  // A partition with more listable verified documents than the map prints.
  for (let i = 0; i < 405; i++) nodes.push(node('wide', `wide/doc/d${String(i).padStart(3, '0')}`, 'VERIFIED', 'doc'));
  // An id with a character that means something in a URL ('?'): reachable only when the segment is percent-encoded.
  nodes.push(node('demo', 'demo/rule/R?1', 'VERIFIED', 'rule', { title: 'Rule with a query mark' }));
  nodes.push(node('secret', 'secret/doc/hidden', 'VERIFIED', 'doc', { title: 'Order status transition hidden' }));
  return nodes;
}

export function startFakeApi({ token = 'right-token', nodes = fixtureNodes() } = {}) {
  const inDomains = (n, d) => !d || d.split(',').includes(n.domain);
  const requests = []; // raw request paths, as sent on the wire
  const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  const server = createServer((req, res) => {
    requests.push(req.url);
    const url = new URL(req.url, 'http://x');
    const p = url.searchParams;
    if (url.pathname === '/api/health') return json(res, 200, { ok: true });
    if (token && req.headers.authorization !== `Bearer ${token}`) return json(res, 401, { error: 'unauthorized' });
    if (url.pathname === '/api/kb/stats') {
      const all = nodes.filter((n) => inDomains(n, p.get('domain')));
      const by = (f) => all.reduce((m, n) => { m[f(n)] = (m[f(n)] || 0) + 1; return m; }, {});
      return json(res, 200, { total: all.length, byGrade: by((n) => n.grade), byTier: by((n) => n.tier), byType: by((n) => n.type), byDomain: by((n) => n.domain), stale: 0, links: 0 });
    }
    if (url.pathname === '/api/kb/nodes') {
      let all = nodes.filter((n) => inDomains(n, p.get('domain')));
      for (const k of ['grade', 'tier', 'type']) if (p.get(k)) all = all.filter((n) => n[k] === p.get(k));
      const limit = Number(p.get('limit') ?? 200);
      return json(res, 200, all.sort((a, b) => a.id.localeCompare(b.id)).slice(0, limit).map((n) => ({ id: n.id, type: n.type, title: n.title, grade: n.grade, tier: n.tier, stale: false, links: 0, source: 'src', domain: n.domain, updatedAt: n.updatedAt })));
    }
    if (url.pathname === '/api/kb/query') {
      const q = (p.get('q') ?? '').toLowerCase().split(/\s+/).filter(Boolean);
      let rows = nodes.filter((n) => inDomains(n, p.get('domain')) && q.length && q.every((t) => n.title.toLowerCase().includes(t)));
      for (const k of ['grade', 'tier', 'type']) if (p.get(k)) rows = rows.filter((n) => n[k].toUpperCase() === p.get(k).toUpperCase());
      const k = Number(p.get('k') ?? 20);
      return json(res, 200, { q: p.get('q'), tokens: q, total: rows.length, hits: rows.slice(0, k).map((n, i) => ({ id: n.id, title: n.title, score: 1 - i / 100, grade: n.grade, tier: n.tier, type: n.type, domain: n.domain, source: 'src', snippet: '' })) });
    }
    // an answer that is not a node (no id), as a misrouted or broken server could give
    if (url.pathname === '/api/kb/nodes/demo/doc/not-a-node') return json(res, 200, {});
    if (url.pathname.startsWith('/api/kb/nodes/')) {
      const id = decodeURIComponent(url.pathname.slice('/api/kb/nodes/'.length));
      const n = nodes.find((x) => x.id === id);
      if (!n) return json(res, 404, { error: 'not found' });
      const backlinks = nodes.filter((m) => m.links.some((l) => l.to === id)).map((m) => ({ id: m.id, title: m.title, domain: m.domain, rel: 'refs' }));
      return json(res, 200, { ...n, backlinks, path: `${n.domain}/${id}.md` });
    }
    json(res, 404, { error: 'not found' });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, requests, base: `http://127.0.0.1:${server.address().port}` })));
}
