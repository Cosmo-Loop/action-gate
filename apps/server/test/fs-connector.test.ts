// FsConnector: symbolic links are not followed out of the root, and one bad entry does not fail the source.
// sourceRead serves exactly the view ingestion captures: no link inside the root aliases an excluded file, a directory exclude hides its subtree.
// Run: npx tsx apps/server/test/fs-connector.test.ts
import './helpers.js';   // first: reads local configuration from an empty directory, not from the developer's own files
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FsConnector } from '../src/connectors/fs.js';

let pass = 0, tot = 0;
const chk = (label: string, cond: boolean, extra = '') => { tot++; if (cond) pass++; console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${label}${extra ? '   -> ' + extra : ''}`); };

const base = mkdtempSync(join(tmpdir(), 'ag-fs-'));
const root = join(base, 'root'); const outside = join(base, 'outside');
mkdirSync(join(root, 'sub'), { recursive: true }); mkdirSync(outside);
writeFileSync(join(outside, 'secret.md'), 'TOP SECRET OUTSIDE\n');
writeFileSync(join(root, 'a.md'), '# A\n'); writeFileSync(join(root, 'sub', 'b.md'), '# B\n');
symlinkSync(outside, join(root, 'ldir'));                          // directory link out of the root
symlinkSync(join(outside, 'secret.md'), join(root, 'link.md'));    // file link out of the root
symlinkSync(join(base, 'missing.md'), join(root, 'dangling.md'));  // dangling link
symlinkSync(join(root, 'loop'), join(root, 'loop'));               // self-referencing link
mkdirSync(join(root, 'locked')); writeFileSync(join(root, 'locked', 'c.md'), '# C\n'); chmodSync(join(root, 'locked'), 0o000);
writeFileSync(join(root, 'unreadable.md'), '# U\n'); chmodSync(join(root, 'unreadable.md'), 0o000);
const asRoot = process.getuid?.() === 0; // root ignores permission bits; the unreadable cases then read normally

try {
  const c = new FsConnector({ id: 's', kind: 'fs', tier: 'tenant', ns: 'n', root, include: ['\\.md$'] }, root);
  let keys: string[] = []; let threw = '';
  try { keys = c.keys(); } catch (e) { threw = (e as Error).message; }
  chk('keys() does not throw on dangling, looping or unreadable entries', !threw, threw);
  chk('regular files inside the root are listed', keys.includes('a.md') && keys.includes('sub/b.md'), keys.join(','));
  chk('a directory link out of the root is not followed', !keys.some((k) => k.startsWith('ldir/')), keys.join(','));
  chk('a file link is not captured', !keys.includes('link.md') && !keys.includes('dangling.md') && !keys.includes('loop'), keys.join(','));
  chk('skipped entries are reported', c.skipped.some((s) => s.key === 'ldir' && /symlink/.test(s.reason)) && c.skipped.some((s) => s.key === 'dangling.md'), JSON.stringify(c.skipped));
  const units: { key: string; content: string }[] = []; let capErr = '';
  try { for await (const u of c.capture()) units.push(u); } catch (e) { capErr = (e as Error).message; }
  chk('capture() completes although one file cannot be read', !capErr, capErr);
  chk('no captured unit carries content from outside the root', !units.some((u) => u.content.includes('TOP SECRET OUTSIDE')));
  if (!asRoot) chk('the unreadable file is skipped and reported', !units.some((u) => u.key === 'unreadable.md') && c.skipped.some((s) => s.key === 'unreadable.md'), JSON.stringify(c.skipped));
  chk('readable files are captured', units.some((u) => u.key === 'a.md') && units.some((u) => u.key === 'sub/b.md'));
  let missing = '';
  try { new FsConnector({ id: 'm', kind: 'fs', tier: 't', ns: 'm', root: join(base, 'nope') }, join(base, 'nope')).keys(); } catch (e) { missing = (e as Error).message; }
  chk('a missing root is still an error (a misconfigured source is not an empty one)', !!missing);
} finally {
  try { chmodSync(join(root, 'locked'), 0o755); chmodSync(join(root, 'unreadable.md'), 0o644); } catch { /* */ }
  rmSync(base, { recursive: true, force: true });
}

{
  const b2 = mkdtempSync(join(tmpdir(), 'ag-view-'));
  const docs = join(b2, 'docs');
  mkdirSync(join(docs, 'internal'), { recursive: true }); mkdirSync(join(docs, 'private')); mkdirSync(join(docs, 'pub'));
  writeFileSync(join(docs, 'readme.md'), 'public readme\n');
  writeFileSync(join(docs, 'internal', 'plan.md'), 'DB_PASSWORD=excluded-secret-1\n');
  writeFileSync(join(docs, 'deploy.env'), 'GITEA_TOKEN=abcd1234\n');
  writeFileSync(join(docs, 'private', 'keys.md'), 'DB_PASSWORD=dir-excluded-2\n');
  writeFileSync(join(docs, 'pub', 'ok.md'), 'nested ok\n');
  symlinkSync('internal/plan.md', join(docs, 'notes.md'));           // a link to an excluded file
  symlinkSync('deploy.env', join(docs, 'env.md'));                   // a link to a file the include does not take
  symlinkSync('pub', join(docs, 'alias'));                           // a directory link to an included folder
  const sources = join(b2, 'sources.json');
  writeFileSync(sources, JSON.stringify({ sources: [{ id: 'docs', kind: 'fs', tier: 'tenant', ns: 'docs', root: docs, include: ['\\.md$'], exclude: ['internal/', '^private$'] }] }));
  process.env.ACTIONGATE_SOURCES = sources;
  const { sourceRead, sourceSearch } = await import('../src/sourceread.js');
  const c = new FsConnector({ id: 'docs', kind: 'fs', tier: 'tenant', ns: 'docs', root: docs, include: ['\\.md$'], exclude: ['internal/', '^private$'] }, docs);
  const keys = c.keys();
  chk('contains() agrees with keys() on every listed key', keys.every((k) => c.contains(k)), keys.join(','));
  const refused = (k: string) => { try { sourceRead('docs', k); return ''; } catch (e) { return (e as Error).message; } };
  for (const k of ['notes.md', 'env.md', 'private/keys.md', 'alias/ok.md', 'internal/plan.md', 'pub//ok.md', './readme.md'])
    chk(`sourceRead refuses a key ingestion would not capture: ${k}`, /^(key-not-in-source|bad-key)/.test(refused(k)) && !c.contains(k), refused(k));
  chk('sourceRead still reads an ingested key, nested ones too', sourceRead('docs', 'readme.md').text === '1: public readme\n2: ' && sourceRead('docs', 'pub/ok.md').count === 2);
  const hits = sourceSearch('docs', 'secret|token|PASSWORD', { regex: true });
  chk('search sees only the ingestion view', hits.total === 0, JSON.stringify(hits.hits));
  rmSync(b2, { recursive: true, force: true });
}
console.log(`\n${pass}/${tot} ${pass === tot ? 'PASS' : 'FAIL'}`);
process.exit(pass === tot ? 0 : 1);
