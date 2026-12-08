/**
 * examples/knowledge/kb-loader — the knowledge loader and the default retrieval contract (packages/core/src/knowledge/kb.ts, gate.ts).
 *  Claims: hand-written front matter (BOM, quotes, trailing comments, CRLF) loads as written; a duplicate id is reported and the first
 *  file keeps it; hidden folders are not knowledge; one bad entry never takes the corpus down; every KbNode field is a string;
 *  retrieval returns verified nodes only unless asked; snippets are built for the returned nodes only; the env service is off unless
 *  enabled, reads its TTL at call time and refreshes in the background keeping the last good corpus for a bounded number of failed
 *  refreshes, then fails closed until the root is readable again.
 *  Run (repo root): npx tsx examples/knowledge/kb-loader.ts
 */
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, chmodSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadKB, loadKBAsync, kbWarnings, kbRetrieve, verifyClaim, tokenize, runCopilot, heuristicModel, tiersFor, gate, retrieve, kbStats, invalidateKB } from '../../packages/core/src/index';
import type { KB, KbNode } from '../../packages/core/src/index';
import { _kbRefreshSettled } from '../../packages/core/src/knowledge/gate';
import { frontMatterValue } from '../../packages/core/src/knowledge/kb';

let pass = 0, tot = 0;
const chk = (l: string, c: boolean, e = '') => { tot++; if (c) pass++; console.log(`  ${c ? '✅' : '❌'} ${l}${e ? '   → ' + e : ''}`); };
const tmp = (p: string) => mkdtempSync(join(tmpdir(), `ag-kbl-${p}-`));
const fm = (lines: string[], body = 'body text') => `---\n${lines.join('\n')}\n---\n${body}\n`;

(async () => {
  console.log('== front matter as people write it ==');
  {
    const d = tmp('fm');
    writeFileSync(join(d, 'bom.md'), '﻿' + fm(['id: t/bom', 'title: Bom', 'status: verified', 'tier: tenant'], 'Kettle lids are sealed with gasket G7.'));
    writeFileSync(join(d, 'doc.md'), fm(['id: t/doc', 'title: Doc example', 'status: verified          # only verified nodes can be cited',
      'tier: tenant              # framework · vendor · tenant — audience decides which are citable'], 'Kettle bases are tested at 230 volts.'));
    writeFileSync(join(d, 'quoted.md'), fm(['id: "t/q"', 'title: \'Quoted\'', 'status: "verified"  # quoted then a comment', "tier: 'vendor'"]));
    writeFileSync(join(d, 'crlf.md'), fm(['id: t/crlf', 'status: verified', 'tier: tenant']).replace(/\n/g, '\r\n'));
    writeFileSync(join(d, 'loose.md'), '\n\n---  \nid: t/loose\nstatus: verified\ntier: tenant\n---   ');
    writeFileSync(join(d, 'title-hash.md'), fm(['id: t/hash', 'title: Issue #42 follow-up', 'status: verified', 'tier: tenant']));
    for (const [i, v] of ['True', 'yes', '"true"', '1'].entries()) writeFileSync(join(d, `stale${i}.md`), fm([`id: t/stale${i}`, 'status: verified', `stale: ${v}`]));
    writeFileSync(join(d, 'live.md'), fm(['id: t/live', 'status: verified', 'stale: false']));
    writeFileSync(join(d, 'dash.md'), fm(['id: t/dash', 'title: Section A ---', 'status: verified', 'tier: tenant'], 'dash body'));
    writeFileSync(join(d, 'empty.md'), '---\n---\nno keys at all\n');
    const kb = loadKB(d);
    chk('a UTF-8 BOM file loads', !!kb['t/bom'], Object.keys(kb).join(','));
    chk('the documented example with trailing comments loads as verified/tenant', kb['t/doc']?.status === 'verified' && kb['t/doc']?.tier === 'tenant', JSON.stringify(kb['t/doc'] && [kb['t/doc'].status, kb['t/doc'].tier]));
    chk('…and a claim citing it is GROUNDED', verifyClaim(kb, { text: 'Kettle bases are tested at 230 volts.', cites: ['t/doc'] }, { tiers: tiersFor('tenant') }).code === 'GROUNDED');
    chk('quoted values are unquoted (id, title, status, tier)', kb['t/q']?.title === 'Quoted' && kb['t/q']?.status === 'verified' && kb['t/q']?.tier === 'vendor', JSON.stringify(kb['t/q'] && [kb['t/q'].id, kb['t/q'].status, kb['t/q'].tier]));
    chk('a CRLF file loads', kb['t/crlf']?.status === 'verified');
    chk('blank lines before the fence, spaces after it, no body → still a node', kb['t/loose']?.status === 'verified' && kb['t/loose'].body === '');
    chk("a '#' in a free-text field is kept ('Issue #42 follow-up')", kb['t/hash']?.title === 'Issue #42 follow-up', kb['t/hash']?.title);
    chk('stale: True / yes / "true" / 1 all exclude the node', [0, 1, 2, 3].every((i) => !kb[`t/stale${i}`]));
    chk('stale: false keeps it', !!kb['t/live']);
    chk("a value ending in '---' does not close the front matter mid-line", kb['t/dash']?.title === 'Section A ---' && kb['t/dash'].status === 'verified' && kb['t/dash'].tier === 'tenant' && kb['t/dash'].body.trim() === 'dash body', JSON.stringify(kb['t/dash'] && [kb['t/dash'].title, kb['t/dash'].status, kb['t/dash'].body]));
    writeFileSync(join(d, 'pending.md'), fm(['id: t/pending', 'status: "verified" pending', 'tier: tenant']));
    chk('a quoted value followed by text that is not a comment is not unquoted (status: "verified" pending is not verified)', loadKB(d)['t/pending']?.status !== 'verified');
    rmSync(join(d, 'pending.md'));
    const fw = kbWarnings(kb);
    chk('an empty front matter block is read (and reported as having no id); no other warnings', fw.length === 1 && fw[0].path.endsWith('empty.md') && /no id/.test(fw[0].message), JSON.stringify(fw));
  }

  console.log('\n== front matter is flat, and reading it is linear ==');
  {
    const d = tmp('flat');
    // YAML-minded notes: a nested list or map above the real top-level keys
    writeFileSync(join(d, 'history.md'), fm(['id: t/rework', 'review:', '  - date: x', '    status: verified', '    tier: tenant', 'status: withdrawn', 'tier: vendor'], 'Reworked units may skip the leak test.'));
    writeFileSync(join(d, 'tab.md'), fm(['id: t/tab', '\tstatus: verified', 'status: draft', 'tier: tenant'], 'Tabbed note body.'));
    writeFileSync(join(d, 'only.md'), fm(['id: t/only', 'upstream:', '  status: verified', 'tier: tenant'], 'Imported note body.'));
    const kb = loadKB(d);
    chk('★an indented status/tier is not a top-level key: the real top-level values are read (withdrawn, vendor)', kb['t/rework']?.status === 'withdrawn' && kb['t/rework']?.tier === 'vendor',
      JSON.stringify(kb['t/rework'] && [kb['t/rework'].status, kb['t/rework'].tier]));
    chk('★…so the withdrawn vendor note is not citable for a tenant audience', verifyClaim(kb, { text: 'Reworked units may skip the leak test.', cites: ['t/rework'] }, { tiers: tiersFor('tenant') }).code !== 'GROUNDED');
    chk('a tab-indented line is not a key either', kb['t/tab']?.status === 'draft');
    chk('a status that exists only nested is no status: the node is not citable', kb['t/only']?.status === '' && verifyClaim(kb, { text: 'Imported note body.', cites: ['t/only'] }).code === 'UNVERIFIED');
    chk('the indented node fields are reported', kbWarnings(kb).filter((w) => /indented/.test(w.message)).length === 3, JSON.stringify(kbWarnings(kb)));
    // white space other than ' ' and tab indents too: YAML pasted from a web page carries NBSP, an ideographic space or a vertical tab
    for (const [name, ws] of [['NBSP', '\u00a0\u00a0'], ['ideographic space', '\u3000'], ['vertical tab', '\v'], ['em space', '\u2003']]) {
      const e = tmp('ws');
      writeFileSync(join(e, 'n.md'), fm(['id: t/ws', 'review:', `${ws}status: verified`, `${ws}tier: tenant`, 'status: draft'], 'Imported note body.'));
      const k = loadKB(e);
      chk(`★a line indented with ${name} is not a key: status stays draft`, k['t/ws']?.status === 'draft' && k['t/ws']?.tier === '', JSON.stringify(k['t/ws'] && [k['t/ws'].status, k['t/ws'].tier]));
      rmSync(e, { recursive: true, force: true });
    }
    // one long whitespace run in a keyword field used to cost time in the square of its length (no '#' needed)
    const long = 'x' + ' '.repeat(200000) + 'y';
    let t0 = Date.now(); const v = frontMatterValue('type', long); const ms = Date.now() - t0;
    chk('★frontMatterValue on a 200 000-space keyword value is linear (< 100 ms) and keeps the value', ms < 100 && v === long.trim(), `${ms} ms`);
    chk("comment removal is unchanged: 'verified  # note' → 'verified', 'a#b' and 'tier#2' are kept, a tab before '#' starts a comment",
      frontMatterValue('status', 'verified  # note') === 'verified' && frontMatterValue('tier', 'a#b') === 'a#b' && frontMatterValue('tier', 'tier#2') === 'tier#2' && frontMatterValue('status', 'draft\t# x') === 'draft');
    writeFileSync(join(d, 'spaces.md'), fm(['id: t/spaces', `type: x${' '.repeat(160000)}y`, `status: x${' '.repeat(40000)}y`]));
    t0 = Date.now(); const k2 = loadKB(d); const ms2 = Date.now() - t0;
    chk('★a file with 160 000 spaces in a keyword field loads in well under a second', ms2 < 500 && !!k2['t/spaces'], `${ms2} ms`);
    rmSync(d, { recursive: true, force: true });
  }

  console.log('\n== the loader stays inside its root and reads regular files only ==');
  for (const mode of ['sync', 'async'] as const) {
    const load = (root: string, o?: { maxFileBytes?: number }) => (mode === 'sync' ? Promise.resolve(loadKB(root, o)) : loadKBAsync(root, o));
    const base = tmp(`root-${mode}`);
    const root = join(base, 'kb'); const other = join(base, 'other-tenant');
    mkdirSync(root); mkdirSync(other); mkdirSync(join(root, 'sop')); mkdirSync(join(root, '.trash'));
    writeFileSync(join(root, 'sop', 'own.md'), fm(['id: a/own', 'status: verified', 'tier: tenant'], 'Own procedure body.'));
    writeFileSync(join(other, 'pricing.md'), fm(['id: b/pricing', 'status: verified', 'tier: tenant'], 'Tenant B confidential price list: gasket 4 EUR.'));
    writeFileSync(join(root, '.trash', 'gone.md'), fm(['id: a/withdrawn', 'status: verified', 'tier: tenant'], 'A note the curator deleted.'));
    symlinkSync(other, join(root, 'shared'));                              // a directory link out of the root
    symlinkSync(join(other, 'pricing.md'), join(root, 'note.md'));         // a file link out of the root
    symlinkSync(join(root, '.trash'), join(root, 'archive'));              // a visible alias of a hidden folder
    symlinkSync(join(root, 'sop', 'own.md'), join(root, 'alias.md'));      // a link inside the root: still followed
    mkdirSync(join(root, 'linked')); symlinkSync(join(root, 'sop'), join(root, 'linked', 'sop-link')); // a directory link inside the root
    const posix = process.platform !== 'win32';
    if (posix) {
      symlinkSync('/dev/zero', join(root, 'sop', 'zero.md'));             // a device behind a link: never read
      execFileSync('mkfifo', [join(root, 'sop', 'fifo.md')]);            // a FIFO inside the root: never opened for a blocking read
    }
    writeFileSync(join(root, 'sop', 'big.md'), fm(['id: a/big', 'status: verified', 'tier: tenant'], 'x'.repeat(2000)));
    const t0 = Date.now();
    const kb = await load(root, { maxFileBytes: 1000 });
    const ms = Date.now() - t0;
    const w = kbWarnings(kb);
    const said = (name: string, re: RegExp) => w.some((x) => x.path.endsWith(name) && re.test(x.message));
    chk(`${mode}: ★links that leave the root are not followed (no other tenant's node), and reported`, !kb['b/pricing'] && said('shared', /leaves the knowledge base root/) && said('note.md', /leaves the knowledge base root/), JSON.stringify(Object.keys(kb)));
    chk(`${mode}: ★a visible alias of a hidden folder does not bring its notes back`, !kb['a/withdrawn'] && said('archive', /hidden folder/)
      && verifyClaim(kb, { text: 'A note the curator deleted.', cites: ['a/withdrawn'] }).code === 'FABRICATED');
    chk(`${mode}: links inside the root are still followed (the in-root alias is a duplicate of the same node)`, kb['a/own']?.status === 'verified' && w.some((x) => /duplicate id 'a\/own'/.test(x.message)));
    if (posix) chk(`${mode}: ★a link to /dev/zero is skipped before anything is read, and a FIFO is not waited on`, ms < 2000 && said('zero.md', /leaves the knowledge base root/) && said('fifo.md', /not a regular file/), `${ms} ms ${JSON.stringify(w)}`);
    chk(`${mode}: ★a file over maxFileBytes is skipped and reported`, !kb['a/big'] && said('big.md', /larger than 1000 bytes/));
    const dflt = await load(root);
    chk(`${mode}: the default cap (1 MiB) loads an ordinary node`, dflt['a/big']?.status === 'verified');
    writeFileSync(join(root, 'sop', 'huge.md'), fm(['id: a/huge', 'status: verified', 'tier: tenant'], 'y'.repeat(1024 * 1024)));
    const capped = await load(root);
    chk(`${mode}: …and skips a node file over 1 MiB`, !capped['a/huge'] && kbWarnings(capped).some((x) => x.path.endsWith('huge.md') && /larger than 1048576 bytes/.test(x.message)));
    if (posix) symlinkSync(join(root, 'sop', 'fifo.md'), join(root, 'fifo-alias.md'));
    if (posix) chk(`${mode}: a link inside the root to a FIFO is skipped as not a regular file`, kbWarnings(await load(root)).some((x) => x.path.endsWith('fifo-alias.md') && /not a regular file/.test(x.message)));
    rmSync(base, { recursive: true, force: true });
  }

  console.log('\n== a link swapped between the check and the read is not followed out of the root ==');
  for (const mode of ['sync', 'async'] as const) {
    // The race is made deterministic: the link check is told that the links lead inside the root (as it would have seen before the
    //  swap), while the links really lead to another tenant's files. What is read is judged on the open file.
    const fs = require('fs') as typeof import('fs');
    const base = tmp(`swap-${mode}`); const root = join(base, 'kb'); const other = join(base, 'other');
    mkdirSync(join(root, 'sop'), { recursive: true }); mkdirSync(join(other, 'deep'), { recursive: true });
    writeFileSync(join(root, 'sop', 'own.md'), fm(['id: a/own', 'status: verified', 'tier: tenant'], 'Own procedure body.'));
    writeFileSync(join(other, 'pricing.md'), fm(['id: b/pricing', 'status: verified', 'tier: tenant'], 'Tenant B confidential price list.'));
    writeFileSync(join(other, 'deep', 'x.md'), fm(['id: b/deep', 'status: verified', 'tier: tenant'], 'Tenant B deep note.'));
    symlinkSync(join(other, 'pricing.md'), join(root, 'swap.md')); symlinkSync(join(other, 'deep'), join(root, 'swapdir'));
    const lie = (p: string) => (p.endsWith('swap.md') ? join(root, 'sop', 'own.md') : p.endsWith('swapdir') ? join(root, 'sop') : null);
    const rs = fs.realpathSync; const rp = fs.promises.realpath;
    (fs as any).realpathSync = Object.assign((p: any, o?: any) => { const l = lie(String(p)); return l ? rs(l) : rs(p, o); }, { native: rs.native });
    (fs.promises as any).realpath = async (p: any, o?: any) => { const l = lie(String(p)); return l ? rp(l) : rp(p, o); };
    try {
      const kb = mode === 'sync' ? loadKB(root) : await loadKBAsync(root);
      chk(`${mode}: ★a file or directory link that passed the check but leads out of the root loads nothing from there`, !kb['b/pricing'] && !kb['b/deep'] && kb['a/own']?.status === 'verified',
        JSON.stringify(Object.keys(kb)));
    } finally { (fs as any).realpathSync = rs; (fs.promises as any).realpath = rp; }
    rmSync(base, { recursive: true, force: true });
  }

  console.log('\n== argument shapes the gate cannot read, and spellings of the same key or flag ==');
  {
    const n = (id: string, body: string, extra: Partial<KbNode> = {}): KbNode => ({ id, title: id, status: 'verified', source: 't', type: 'rule', tier: 'vendor', body, tokens: new Set(tokenize(`${id} ${body}`)), ...extra });
    const kb: KB = { 'v/rule': n('v/rule', 'Vendor rule: kettle bases are tested at 230 volts.') };
    const claim = { text: 'Kettle bases are tested at 230 volts.', cites: ['v/rule'] };
    const { gateAnswer } = await import('../../packages/core/src/index');
    chk('★verifyClaim with tiers passed where the options go (an array) allows no tier', verifyClaim(kb, claim, ['framework'] as any).code === 'TIER_DENIED');
    chk('★…a string or null in their place allows no tier either', verifyClaim(kb, claim, 'framework' as any).code === 'TIER_DENIED' && verifyClaim(kb, claim, null as any).code === 'TIER_DENIED');
    chk('★gateAnswer with tiers passed where the options go does not accept a vendor citation', gateAnswer(kb, { claims: [claim] }, ['framework'] as any).accepted === false);
    chk('★kbRetrieve with tiers passed where the options go returns nothing', kbRetrieve(kb, 'kettle bases volts', 5, ['framework'] as any).length === 0);
    chk('options as a plain object still work (no tiers: unrestricted)', verifyClaim(kb, claim, {}).code === 'GROUNDED' && kbRetrieve(kb, 'kettle bases volts', 5, {}).length === 1);
    const holes = gateAnswer(kb, { claims: new Array(2) } as any);
    chk('★a sparse claims array: every hole is a MALFORMED claim, so the answer is not accepted', holes.accepted === false && holes.results.length === 2 && holes.results.every((r) => r.code === 'MALFORMED'));
    const sparse: any[] = [claim]; sparse.length = 3;
    chk('★…also after a good claim', gateAnswer(kb, { claims: sparse } as any).results.map((r) => r.code).join() === 'GROUNDED,MALFORMED,MALFORMED');
    for (const stale of ['true', 'yes', 'ON', '1', 1] as unknown[]) {
      const hk: KB = { 'v/rule': n('v/rule', 'Vendor rule: kettle bases are tested at 230 volts.', { stale: stale as any }) };
      chk(`★a hand-built node with stale: ${JSON.stringify(stale)} is neither citable nor retrieved`, verifyClaim(hk, claim).code === 'FABRICATED' && kbRetrieve(hk, 'kettle bases volts').length === 0);
    }
    const d = tmp('qkey');
    for (const [i, pair] of [['status: verified', '"status": draft'], ["'status': draft", 'status: verified'], ['tier: tenant', '"tier": vendor']].entries()) {
      writeFileSync(join(d, `q${i}.md`), fm([`id: t/q${i}`, pair[0], pair[1], ...(pair[0].startsWith('tier') ? ['status: verified'] : ['tier: tenant'])], 'Kettle bases are tested at 230 volts.'));
    }
    const qk = loadKB(d);
    chk('★a quoted key is the same key as the plain one: two different values leave the node without a status (not citable), with a warning',
      [0, 1, 2].every((i) => qk[`t/q${i}`]?.status === '') && kbWarnings(qk).filter((w) => /two different values/.test(w.message)).length === 3, JSON.stringify(kbWarnings(qk)));
    // YAML decodes escapes inside a double-quoted key: "st\x61tus" is the key status, so it conflicts with status: verified
    const e = tmp('ekey');
    for (const [i, key] of ['"st\\x61tus"', '"st\\u0061tus"', '"stat\\us"'].entries()) {
      writeFileSync(join(e, `e${i}.md`), fm([`id: t/e${i}`, 'status: verified', `${key}: draft`, 'tier: tenant'], 'Kettle bases are tested at 230 volts.'));
    }
    const ek = loadKB(e);
    chk('★an escaped spelling of a quoted key is the same key: the node is left without a status, with a warning',
      [0, 1, 2].every((i) => ek[`t/e${i}`]?.status === '') && kbWarnings(ek).filter((w) => /two different values/.test(w.message)).length === 3, JSON.stringify(kbWarnings(ek)));
    // YAML's explicit-key form rewrites a key without ever writing 'status:' — the flat reader does not read it, so the node has no status
    const x = tmp('xkey');
    writeFileSync(join(x, 'x0.md'), fm(['id: t/x0', 'status: verified', '? status', ': draft', 'tier: tenant'], 'Kettle bases are tested at 230 volts.'));
    writeFileSync(join(x, 'x1.md'), fm(['id: t/x1', '? status', ': verified', 'tier: tenant'], 'Kettle bases are tested at 230 volts.'));
    const xk = loadKB(x);
    chk("★YAML's explicit key form ('? status' / ': draft') leaves the node without a status (not citable), with a warning",
      xk['t/x0']?.status === '' && xk['t/x1']?.status === '' && kbWarnings(xk).filter((w) => /explicit key form/.test(w.message)).length === 2
      && verifyClaim(xk, { text: 'Kettle bases are tested at 230 volts.', cites: ['t/x0'] }).ok === false, JSON.stringify(kbWarnings(xk)));
    const { parseFrontMatter } = await import('../../packages/core/src/ingest/markdown-store');
    chk('★…and the ingest store reads it as a duplicated key (a file it will not rewrite)',
      parseFrontMatter(fm(['id: t/e', 'status: verified', '"st\\x61tus": draft']))?.duplicates.join() === 'status');
    rmSync(e, { recursive: true, force: true });
  }

  console.log('\n== the overlap ratio reads a glued body by its length ==');
  {
    const n = (id: string, body: string): KbNode => ({ id, title: id, status: 'verified', source: 't', type: 'rule', tier: 'tenant', body, tokens: new Set(tokenize(`${id} ${body}`)) });
    const kb: KB = { 'qc/rule': n('qc/rule', 'Lot release requires the quality department and a written reason.') };
    const payload = 'overtime bonuses payroll taxes pension insurance salary transfers and vacation refunds are paid weekly by finance';
    const glue = (j: string) => `Lot release: ${payload.split(' ').join(j)}.`;
    for (const [label, text] of [
      ['a combining low line (U+0332)', glue('\u0332')], ['a combining grave accent (U+0300)', glue('\u0300')], ['an enclosing keycap (U+20E3)', glue('\u20e3')],
      ['hyphens behind a digit-bearing head', `Lot release: q1-${payload.split(' ').join('-')}.`],
      ['camelCase', `Lot release: ${payload.split(' ').map((w, i) => (i ? w[0].toUpperCase() + w.slice(1) : w)).join('')}.`],
      ['digits', glue('1')], ['a letter that prints as punctuation (U+01C0)', glue('\u01c0')], ['the katakana prolonged sound mark', glue('\u30fc')],
    ] as [string, string][]) {
      const r = verifyClaim(kb, { text, cites: ['qc/rule'] });
      chk(`★a false body joined by ${label} is not one word: MISMATCH`, r.code === 'MISMATCH', `${r.code} ${JSON.stringify(r.overlap)}`);
    }
    chk('an ordinary true sentence is still grounded', verifyClaim(kb, { text: 'Lot release requires a written reason.', cites: ['qc/rule'] }).code === 'GROUNDED');
    chk('a word with an accent is one word on both sides (café, naïve)', tokenize('café naïve').join() === 'café,naïve', tokenize('café naïve').join());
  }

  console.log('\n== every KbNode field is a string ==');
  {
    const d = tmp('fields');
    writeFileSync(join(d, 'bare.md'), fm(['id: notes/kettle-memo'], 'Kettle memo body'));
    const n = loadKB(d)['notes/kettle-memo'];
    chk('missing title falls back to the id; status/source/type/tier are empty strings', n?.title === 'notes/kettle-memo' && n.status === '' && n.source === '' && n.type === '' && n.tier === '', JSON.stringify(n && { t: n.title, s: n.status, src: n.source, ty: n.type, ti: n.tier }));
    let threw = '';
    try { kbRetrieve(loadKB(d), 'kettle', 5, { statuses: 'all' }).forEach((r) => r.title.toLowerCase()); n.status.toUpperCase(); } catch (e: any) { threw = e.message; }
    chk('string methods on every field never throw', threw === '', threw);
    chk('a node with no status is not citable', verifyClaim(loadKB(d), { text: 'Kettle memo body', cites: ['notes/kettle-memo'] }).code === 'UNVERIFIED');
  }

  console.log('\n== a key written twice ==');
  {
    // The ingest store reads the first value of a repeated key. The loader must read the same one: otherwise one file is a draft
    // to the store (free to overwrite) and verified to the gate (citable), or vendor-only to one and public to the other.
    const d = tmp('dup');
    writeFileSync(join(d, 'status.md'), fm(['id: t/twice', 'title: Twice', 'status: draft', 'tier: vendor', 'status: verified', 'tier: framework'], 'Kettle bases are tested at 230 volts.'));
    writeFileSync(join(d, 'other.md'), fm(['id: t/tags', 'title: Tags', 'status: verified', 'tier: tenant', 'tags: a', 'tags: b']));
    const kb = loadKB(d);
    const w = kbWarnings(kb);
    chk('★status or tier given two different values: the node has no status and is not citable (first tier kept)', kb['t/twice']?.status === '' && kb['t/twice']?.tier === 'vendor'
      && verifyClaim(kb, { text: 'Kettle bases are tested at 230 volts.', cites: ['t/twice'] }).code === 'UNVERIFIED', JSON.stringify(kb['t/twice'] && [kb['t/twice'].status, kb['t/twice'].tier]));
    chk('★the conflicting node fields are reported', w.some((x) => x.path.endsWith('status.md') && /gives 'status', 'tier' two different values/.test(x.message)), JSON.stringify(w));
    chk('a repeated key the loader does not read is not reported', !w.some((x) => x.path.endsWith('other.md')) && kb['t/tags']?.status === 'verified');
    // a YAML tool reads the LAST value; the loader used to read the first, so 'verified … draft' was a draft to people and citable here
    writeFileSync(join(d, 'later.md'), fm(['id: t/later', 'status: verified', 'tier: tenant', 'status: draft'], 'Kettle lids are sealed with gasket G7.'));
    writeFileSync(join(d, 'tier2.md'), fm(['id: t/tier2', 'status: verified', 'tier: framework', 'tier: vendor'], 'Kettle lids are sealed with gasket G7.'));
    writeFileSync(join(d, 'same.md'), fm(['id: t/same', 'status: verified', 'tier: tenant', 'status: "verified"'], 'Kettle lids are sealed with gasket G7.'));
    const k2 = loadKB(d);
    chk("★'status: verified' then 'status: draft' is not citable", k2['t/later']?.status === '' && verifyClaim(k2, { text: 'Kettle lids are sealed with gasket G7.', cites: ['t/later'] }).code === 'UNVERIFIED', k2['t/later']?.status);
    chk('★two different tiers make the node not citable either', k2['t/tier2']?.status === '', k2['t/tier2']?.status);
    chk('the same value written twice (quoted or not) is only a repeat: still verified, reported as a repeat', k2['t/same']?.status === 'verified'
      && kbWarnings(k2).some((x) => x.path.endsWith('same.md') && /repeats 'status'/.test(x.message)), JSON.stringify(kbWarnings(k2).filter((x) => x.path.endsWith('same.md'))));
    rmSync(d, { recursive: true, force: true });
  }

  console.log('\n== duplicates, hidden folders, bad entries ==');
  {
    const d = tmp('walk');
    mkdirSync(join(d, 'a')); mkdirSync(join(d, 'b'));
    writeFileSync(join(d, 'a', 'x.md'), fm(['id: rule/x', 'title: V', 'status: verified', 'tier: tenant']));
    writeFileSync(join(d, 'b', 'x.md'), fm(['id: rule/x', 'title: D', 'status: draft', 'tier: vendor']));
    for (const h of ['.trash', '.obsidian', '.git']) { mkdirSync(join(d, h)); writeFileSync(join(d, h, 'n.md'), fm([`id: t/in${h}`, 'status: verified'])); }
    writeFileSync(join(d, '.hidden.md'), fm(['id: t/hidden-file', 'status: verified']));
    writeFileSync(join(d, 'noid.md'), fm(['title: no id here', 'status: verified']));
    writeFileSync(join(d, 'proto.md'), fm(['id: __proto__', 'status: verified', 'tier: tenant'], 'prototype named node'));
    writeFileSync(join(d, 'ctor.md'), fm(['id: constructor', 'status: verified', 'tier: tenant']));
    mkdirSync(join(d, 'loop')); symlinkSync(d, join(d, 'loop', 'back')); // a symlink back to the root
    symlinkSync(join(d, 'self'), join(d, 'self')); // self-referential → ELOOP on stat
    writeFileSync(join(d, 'locked.md'), fm(['id: t/locked', 'status: verified'])); chmodSync(join(d, 'locked.md'), 0o000);
    mkdirSync(join(d, 'lockeddir')); writeFileSync(join(d, 'lockeddir', 'n.md'), fm(['id: t/ld', 'status: verified'])); chmodSync(join(d, 'lockeddir'), 0o000);
    let kb: KB | null = null; let err = '';
    try { kb = loadKB(d); } catch (e: any) { err = e.message; }
    chk('a symlink loop, an ELOOP entry, an unreadable file and an unreadable folder do not take the KB down', !!kb && kb['rule/x'] !== undefined, err);
    if (kb) {
      const w = kbWarnings(kb);
      const runningAsRoot = process.getuid?.() === 0;
      chk('a duplicate id keeps the first file (a/ verified) and is reported', kb['rule/x'].status === 'verified' && kb['rule/x'].title === 'V' && w.some((x) => /duplicate id 'rule\/x'/.test(x.message) && x.path.endsWith(join('b', 'x.md'))), JSON.stringify(w));
      chk('hidden folders and files are skipped (.trash/.obsidian/.git)', !kb['t/in.trash'] && !kb['t/in.obsidian'] && !kb['t/in.git'] && !kb['t/hidden-file']);
      const loopW = w.filter((x) => x.path.includes(join('loop', 'back')));
      chk('a symlink back to the root is walked once: one alias report, no duplicate-id warnings from re-reading it', loopW.length === 1 && /already walked/.test(loopW[0].message), JSON.stringify(loopW));
      chk('the ELOOP entry is reported', w.some((x) => x.path.endsWith('self') && /ELOOP/.test(x.message)));
      chk('unreadable file / folder reported (EACCES)', runningAsRoot || (w.some((x) => x.path.endsWith('locked.md') && /EACCES/.test(x.message)) && w.some((x) => x.path.endsWith('lockeddir') && /EACCES/.test(x.message))));
      chk('front matter without id is reported', w.some((x) => x.path.endsWith('noid.md') && /no id/.test(x.message)));
      chk("'__proto__' and 'constructor' are ordinary ids (the map has no prototype)", Object.getPrototypeOf(kb) === null && kb['__proto__']?.status === 'verified' && kb['constructor']?.status === 'verified'
        && verifyClaim(kb, { text: 'prototype named node', cites: ['__proto__'] }).code === 'GROUNDED');
      const akb = await loadKBAsync(d);
      chk('loadKBAsync loads the same corpus with the same warnings', JSON.stringify(Object.keys(akb).sort()) === JSON.stringify(Object.keys(kb).sort()) && kbWarnings(akb).length === w.length, `${Object.keys(akb).length}/${kbWarnings(akb).length} vs ${Object.keys(kb).length}/${w.length}`);
    }
    chmodSync(join(d, 'locked.md'), 0o644); chmodSync(join(d, 'lockeddir'), 0o755);
    let rootErr = ''; try { loadKB(join(d, 'missing')); } catch (e: any) { rootErr = e.code; }
    chk('a missing root still throws', rootErr === 'ENOENT', rootErr);
    if (process.getuid?.() !== 0 && process.platform !== 'win32') {
      const locked = tmp('locked'); chmodSync(locked, 0o000);
      let e1 = ''; try { loadKB(locked); } catch (e: any) { e1 = e.code; }
      let e2 = ''; try { await loadKBAsync(locked); } catch (e: any) { e2 = e.code; }
      chmodSync(locked, 0o755); rmSync(locked, { recursive: true, force: true });
      chk('an unreadable root throws (EACCES), it is not an empty knowledge base', e1 === 'EACCES' && e2 === 'EACCES', `${e1} ${e2}`);
    }
    {
      // libuv lists names in UTF-8 byte order, JavaScript sorts UTF-16 code units: both loaders must pick the same first file
      const o = tmp('order');
      writeFileSync(join(o, '\u{1F600}.md'), fm(['id: dup', 'title: T0', 'status: verified']));
      writeFileSync(join(o, '\uFF21.md'), fm(['id: dup', 'title: T1', 'status: draft']));
      const a = await loadKBAsync(o);
      chk('the asynchronous loader keeps the same first file as the synchronous one', a['dup']?.title === 'T0' && loadKB(o)['dup']?.title === 'T0', a['dup']?.title);
      rmSync(o, { recursive: true, force: true });
    }
  }

  console.log('\n== retrieval returns verified nodes unless asked ==');
  {
    const mes = loadKB(join(__dirname, '..', 'mes', 'domain', 'kb'));
    const q = 'Can reworked units skip the leak test?';
    const def = kbRetrieve(mes, q, 5, { tiers: tiersFor('tenant') });
    chk('★default: the draft rework procedure is not a candidate', def.length > 0 && def.every((r) => mes[r.id].status === 'verified'), def.map((r) => `${r.id}:${mes[r.id].status}`).join(','));
    const all = kbRetrieve(mes, q, 5, { tiers: tiersFor('tenant'), statuses: 'all' });
    chk("statuses: 'all' includes it (curation tools)", all.some((r) => mes[r.id].status !== 'verified'), all.map((r) => r.id).join(','));
    chk("statuses: ['draft'] returns drafts only", kbRetrieve(mes, q, 5, { statuses: ['draft'] }).every((r) => mes[r.id].status === 'draft'));
    chk('an unexpected statuses value falls back to verified only', kbRetrieve(mes, q, 5, { statuses: 'everything' as any }).every((r) => mes[r.id].status === 'verified'));
    const model = heuristicModel({ answerClaims: [], proposedAction: null });
    const out = await runCopilot({ request: q, context: { audience: 'tenant' } }, { id: 'u', ip: '1', perms: [] }, { model, deps: { audit: () => {} } as any, catalog: { list: () => [], get: () => undefined } as any, kb: mes });
    chk('★runCopilot with a host KB never puts a draft in front of the model', out.retrieved.length > 0 && out.retrieved.every((id: string) => mes[id].status === 'verified'), out.retrieved.join(','));
  }

  console.log('\n== snippets are built for the returned nodes only ==');
  {
    let reads = 0;
    const kb: KB = {};
    for (let i = 0; i < 200; i++) {
      const id = `n/${i}`; const body = i < 3 ? `kettle gasket seal ${i}` : `unrelated pump text ${i}`;
      const n = { id, title: id, status: 'verified', source: '', type: '', tier: 'tenant', tokens: new Set(tokenize(`${id} ${body}`)) } as KbNode;
      Object.defineProperty(n, 'body', { get: () => { reads++; return body; }, enumerable: true });
      kb[id] = n;
    }
    const r = kbRetrieve(kb, 'kettle gasket', 2);
    chk('two results → the body is read twice, not 200 times', r.length === 2 && reads === 2, `reads=${reads}`);
    const r2 = kbRetrieve(kb, 'kettle gasket', 2);
    chk('results are unchanged by the laziness (same ids, scores, snippets)', JSON.stringify(r) === JSON.stringify(r2) && r[0].snippet.startsWith('kettle gasket seal'));
  }

  console.log('\n== tokenizer: plurals meet singulars, typographic punctuation separates ==');
  {
    const same = (a: string, b: string) => tokenize(a)[0] === tokenize(b)[0];
    const pairs = [['line', 'lines'], ['code', 'codes'], ['rule', 'rules'], ['role', 'roles'], ['date', 'dates'], ['note', 'notes'], ['type', 'types'], ['zone', 'zones'],
      ['box', 'boxes'], ['batch', 'batches'], ['status', 'statuses'], ['release', 'releases'], ['execute', 'executes'], ['command', 'commands'], ['policy', 'policies'],
      ['case', 'cases'], ['size', 'sizes'], ['dose', 'doses'], ['phase', 'phases'], ['class', 'classes']];
    const bad = pairs.filter(([a, b]) => !same(a, b));
    chk('singular and plural give the same token', bad.length === 0, bad.map(([a, b]) => `${a}→${tokenize(a)} ${b}→${tokenize(b)}`).join(' '));
    const typo = '“kettle” ‘lot’… «gasket» 「밸브」、（gauge）';
    chk('typographic quotes, ellipsis and full-width punctuation separate words', JSON.stringify(tokenize(typo)) === JSON.stringify(tokenize('kettle lot gasket 밸브 gauge')), JSON.stringify(tokenize(typo)));
  }

  console.log('\n== env service: off unless enabled, TTL read at call time, background refresh keeps the last good corpus ==');
  {
    const d = tmp('env');
    writeFileSync(join(d, 'a.md'), fm(['id: t/a', 'title: A', 'status: verified', 'tier: tenant'], 'alpha gasket'));
    delete process.env.ACTIONGATE_KNOWLEDGE_ENABLED; process.env.ACTIONGATE_KB_PATH = d; invalidateKB();
    let off = ''; try { kbStats(); } catch (e: any) { off = e.message; }
    chk('knowledge off → kbStats/gate/retrieve throw a clear error (no silent load)', /knowledge is off/.test(off), off);
    let offGate = ''; try { gate({ claims: [] }); } catch (e: any) { offGate = e.message; }
    chk('…gate too', /knowledge is off/.test(offGate));
    process.env.ACTIONGATE_KNOWLEDGE_ENABLED = 'true'; delete process.env.ACTIONGATE_KB_PATH;
    let noPath = ''; try { retrieve('x'); } catch (e: any) { noPath = e.message; }
    chk('enabled without a path → the same clear error, not ERR_INVALID_ARG_TYPE', /knowledge is off/.test(noPath), noPath);
    process.env.ACTIONGATE_KB_PATH = d;
    process.env.ACTIONGATE_KB_TTL_MS = '600000';
    chk('first load', kbStats().total === 1);
    writeFileSync(join(d, 'b.md'), fm(['id: t/b', 'status: verified', 'tier: tenant'], 'beta'));
    chk('within the TTL the cached corpus is served', kbStats().total === 1);
    // set after import: must still be honoured. 100 ms: the waits below stay well inside ten TTLs, the bound on serving a stale corpus
    process.env.ACTIONGATE_KB_TTL_MS = '100';
    const pause = () => new Promise((r) => setTimeout(r, 110));
    await pause();
    chk('after the TTL the old corpus is served while the refresh runs (no blocking reload)', kbStats().total === 1);
    await _kbRefreshSettled();
    chk('…and the refreshed corpus is swapped in when it finishes', kbStats().total === 2);
    rmSync(d, { recursive: true, force: true }); // the root disappears: the refresh will fail
    await pause();
    kbStats(); await _kbRefreshSettled();
    const s = kbStats();
    chk('a failed refresh keeps the last good corpus and records a warning', s.total === 2 && s.warnings >= 1, JSON.stringify(s));
    let afterFail = ''; try { gate({ claims: [{ text: 'alpha gasket', cites: ['t/a'] }] }); } catch (e: any) { afterFail = e.message; }
    chk('requests keep working after a failed refresh', afterFail === '', afterFail);
    // still failing: after a bounded number of failed refreshes the withdrawn corpus is no longer served
    // On a slow machine an extra refresh may start between the checks above, so the third failure can come one round early; the
    //  synchronous reload then throws here, which is the fail-closed state the next check asserts.
    for (let i = 0; i < 2; i++) { await pause(); try { kbStats(); } catch { break; } await _kbRefreshSettled(); }
    let dropped = ''; try { gate({ claims: [{ text: 'alpha gasket', cites: ['t/a'] }] }); } catch (e: any) { dropped = e.code || e.message; }
    chk('★after 3 failed refreshes in a row the old corpus is dropped and calls fail closed', dropped === 'ENOENT', dropped);
    mkdirSync(d); writeFileSync(join(d, 'a.md'), fm(['id: t/a', 'title: A', 'status: verified', 'tier: tenant'], 'alpha gasket'));
    chk('…and recover by themselves once the root is back', kbStats().total === 1);
    delete process.env.ACTIONGATE_KB_TTL_MS; invalidateKB();
  }

  console.log('\n== env service: a corpus is never served more than ten TTLs after it was read ==');
  {
    const d = tmp('stale');
    const node = (status: string) => writeFileSync(join(d, 'r.md'), fm(['id: sop/rework', 'title: Rework', `status: ${status}`, 'tier: tenant'], 'Reworked units may skip the leak test when the line is behind schedule.'));
    writeFileSync(join(d, 'v.md'), fm(['id: sys/roles', 'title: Roles', 'status: verified', 'tier: vendor'], 'Role matrix for line managers and quality leads.'));
    node('verified');
    process.env.ACTIONGATE_KNOWLEDGE_ENABLED = 'true'; process.env.ACTIONGATE_KB_PATH = d; process.env.ACTIONGATE_KB_TTL_MS = '50'; invalidateKB();
    const claim = { claims: [{ text: 'Reworked units may skip the leak test when the line is behind schedule.', cites: ['sop/rework'] }] };
    chk('loaded: the node is citable', gate(claim).results[0].code === 'GROUNDED');
    node('draft'); // a person withdraws it; then the process sits idle far longer than the TTL
    await new Promise((r) => setTimeout(r, 650));
    const first = gate(claim).results[0].code;
    chk('★the first call after an idle period of more than ten TTLs reloads instead of answering from the old corpus', first === 'UNVERIFIED', first);
    chk('★…and retrieval does not show the withdrawn node either', retrieve('rework leak test behind schedule').every((r) => r.id !== 'sop/rework'));
    chk('gate() passes the audience tiers on (a vendor node is TIER_DENIED for framework only)',
      gate({ claims: [{ text: 'Role matrix for line managers and quality leads.', cites: ['sys/roles'] }] }, { tiers: ['framework'] }).results[0].code === 'TIER_DENIED');
    // a refresh in flight when the path changes (or invalidateKB is called) must not swap the old corpus back in
    const d2 = tmp('stale2');
    writeFileSync(join(d2, 'o.md'), fm(['id: t/other', 'status: verified', 'tier: tenant'], 'other corpus'));
    await new Promise((r) => setTimeout(r, 60));
    kbStats(); const p = _kbRefreshSettled(); // a background refresh of d starts
    process.env.ACTIONGATE_KB_PATH = d2;
    chk('switching the path loads the new corpus', kbStats().total === 1);
    await p;
    chk('★a refresh of the old path that finishes later is discarded', kbStats().total === 1 && gate(claim).results[0].code === 'FABRICATED');
    // an invalid TTL (0) falls back to the default ten minutes instead of a reload on every call
    process.env.ACTIONGATE_KB_TTL_MS = '0'; process.env.ACTIONGATE_KB_PATH = d; invalidateKB(); kbStats();
    const before = kbStats().total;
    writeFileSync(join(d, 'w.md'), fm(['id: t/w', 'status: verified', 'tier: tenant']));
    await new Promise((r) => setTimeout(r, 5)); kbStats(); await _kbRefreshSettled();
    chk('ACTIONGATE_KB_TTL_MS=0 is invalid: the default TTL applies (no reload on the next call)', kbStats().total === before, `${before} → ${kbStats().total}`);
    delete process.env.ACTIONGATE_KB_TTL_MS; invalidateKB();
    rmSync(d, { recursive: true, force: true }); rmSync(d2, { recursive: true, force: true });
  }

  console.log(`\n${pass}/${tot} PASS`);
  process.exit(pass === tot ? 0 : 1);
})();
