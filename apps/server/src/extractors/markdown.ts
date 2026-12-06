/**
 * markdown extractor (deterministic, no LLM) — one .md file → one doc node + n H2 section nodes.
 *  · Reads frontmatter (title/type/description/name, metadata.type) — one or two levels of keys, no YAML parser
 *  · Sections are delimited only by `## ` outside code fences → the search unit is the section, not the document
 *  · [[wiki]] and [x](rel.md) links resolve only to files within the same source ('refs'); outside ones are skipped (no dangling)
 *  · section → document 'part-of'
 *  · ids are ASCII only (NODE_ID_RE). Non-ASCII paths/titles are stabilized as ascii slug + hash.
 *  · Even human-written rules/guidelines get their grade from the method → DICTIONARY. VERIFIED only via the human button.
 */
import { createHash } from 'node:crypto';
import { basename, dirname, join, normalize } from 'node:path';
import type { Extractor, NodeDraft, SourceConnector, SourceUnit } from '@cosmo-loop/action-gate/ingest';
import { nodeId } from '@cosmo-loop/action-gate/ingest';
import type { FsConnector } from '../connectors/fs.js';
import { redactProse } from './peers.js';

const keysCache = new WeakMap<object, string[]>();
// link-resolution candidates = linkKeys (own source ∪ linkPeers) — links to peer files survive a partition split.
const keysOf = (fs: FsConnector) => { let k = keysCache.get(fs); if (!k) { k = fs.linkKeys(); keysCache.set(fs, k); } return k; };
/** The cache may go stale after a run, so it refreshes naturally when the connector instance changes (new one per run). */

const hash6 = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 6);
const ascii = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
/** Path key → ASCII-safe key — a hash suffix avoids collisions when non-ASCII is present */
const safeKey = (key: string) => {
  // strip leading '_'/'-'/'.' from segments (NODE_ID_RE: segments start alphanumeric) — e.g. `_MAPS/tech-MAP.md`
  const a = key.replace(/[^A-Za-z0-9/._-]+/g, '-').replace(/(^|\/)[._-]+/g, '$1');
  return a === key ? key : /[^A-Za-z0-9/._-]/.test(key) ? `${a}-${hash6(key)}` : a;
};

export interface Frontmatter { [k: string]: string }
export function parseFrontmatter(src: string): { fm: Frontmatter; body: string } {
  const m = src.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { fm: {}, body: src };
  const fm: Frontmatter = {};
  let top = '';
  for (const line of m[1].split('\n')) {
    const t = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (t) { top = t[1]; if (t[2] !== '') fm[top] = unq(t[2]); continue; }
    const n = line.match(/^\s+([A-Za-z_][\w-]*):\s*(.*)$/);
    if (n && top) fm[`${top}.${n[1]}`] = unq(n[2]);
  }
  return { fm, body: src.slice(m[0].length) };
}
const unq = (v: string) => v.trim().replace(/^["'](.*)["']$/, '$1');

interface Section { heading: string; text: string }
/** Split only at H2 headings outside code fences */
export function splitSections(body: string): { intro: string; sections: Section[] } {
  const lines = body.split('\n');
  let fence = false; let cur: Section | null = null; const intro: string[] = []; const sections: Section[] = [];
  for (const l of lines) {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    const h = !fence && l.match(/^##\s+(.+?)\s*#*\s*$/);
    if (h) { cur = { heading: h[1].trim(), text: '' }; sections.push(cur); continue; }
    if (cur) cur.text += l + '\n'; else intro.push(l);
  }
  return { intro: intro.join('\n').trim(), sections: sections.map((s) => ({ ...s, text: s.text.trim() })) };
}

// link patterns are bounded (no brackets or newlines inside a part, length caps): unbounded parts made every '[[' or '[](' of an
// unterminated run rescan the rest of the file, which is quadratic on the server's event loop
const WIKI_RE = /\[\[([^\[\]|#\n]{1,300})(?:#[^\[\]|\n]{0,300})?(?:\|[^\[\]\n]{0,300})?\]\]/g;
const MDLINK_RE = /\[[^\[\]\n]{0,500}\]\((?!https?:|mailto:)([^()\[\]#\s]{1,500}\.md)(?:#[^()\s]{0,300})?\)/g;

/** ns of the source owning a resolved key — own ns if own source accepts the key, else the ns of the peer (linkPeers) that does.
 *  (Links to peer files used to be built with the own ns and dangled once vaults were split into separate sources) */
function nsOf(fs: FsConnector, key: string): string {
  if (fs.accepts(key)) return fs.ns;
  return fs.peerConnectors().find((p) => p.accepts(key))?.ns ?? fs.ns;
}

function resolveDoc(fromKey: string, target: string, fs: FsConnector): string | null {
  const keys = keysOf(fs);
  const t = target.trim().replace(/\\/g, '/');
  const cands = t.endsWith('.md') ? [t] : [`${t}.md`, t];
  // 1) relative path
  for (const c of cands) {
    const rel = normalize(join(dirname(fromKey), c)).replace(/\\/g, '/');
    if (keys.includes(rel)) return rel;
  }
  // 2) relative to the source root / file-name match (case-insensitive)
  const lc = cands.map((c) => c.toLowerCase());
  const hit = keys.find((k) => { const kl = k.toLowerCase(); return lc.some((c) => kl === c || kl.endsWith('/' + c) || basename(kl) === basename(c)); });
  return hit || null;
}

export const markdownExtractor: Extractor = {
  id: 'markdown', method: 'deterministic',
  accepts: (u) => u.kind === 'file' && /\.md$/i.test(u.key),
  async extract(u0: SourceUnit, c: SourceConnector): Promise<NodeDraft[]> {
    const u: SourceUnit = { ...u0, content: redactProse(u0.content) }; // secrets (password= etc.) are never embedded in node bodies
    const fs = c as FsConnector;
    const { fm, body } = parseFrontmatter(u.content);
    const { intro, sections } = splitSections(body);
    const h1 = body.match(/^#\s+(.+?)\s*$/m)?.[1]?.trim();
    const title = fm.title || h1 || fm.name || basename(u.key, '.md');
    const type = ascii(fm.type || fm['metadata.type'] || 'doc') || 'doc';
    const key = safeKey(u.key);
    const docId = nodeId(fs.ns, 'doc', key);

    // inter-document links (within the same source only)
    const refs = new Set<string>();
    for (const re of [WIKI_RE, MDLINK_RE]) for (const m of u.content.matchAll(re)) {
      const k = resolveDoc(u.key, m[1], fs);
      if (k && k !== u.key) refs.add(nodeId(nsOf(fs, k), 'doc', safeKey(k)));
    }
    const words = body.split(/\s+/).filter(Boolean).length;

    const drafts: NodeDraft[] = [];
    const secIds = sections.map((s, i) => nodeId(fs.ns, 'section', `${key}#s${i + 1}-${ascii(s.heading) || hash6(s.heading)}`));
    const docBody = [
      fm.description ? `${fm.description}\n` : '',
      `- path: \`${u.key}\``, `- type: ${type}`, `- words: ${words}`, `- sections: ${sections.length}`,
      intro ? `\n${intro}` : '',
      sections.length ? `\n## Sections\n${sections.map((s, i) => `- ${s.heading} → [[${secIds[i]}]]`).join('\n')}` : '',
    ].filter(Boolean).join('\n');
    drafts.push({ id: docId, type, title, body: docBody, grade: 'DICTIONARY', tier: c.tier,
      links: [...refs].map((to) => ({ to, rel: 'refs' })), meta: { path: u.key, words, sections: sections.length, fmType: fm.type || fm['metadata.type'] || null, fmStatus: fm.status || null, fmId: fm.id || null } });

    sections.forEach((s, i) => {
      if (!s.text) return;
      drafts.push({ id: secIds[i], type: 'section', title: `${title} › ${s.heading}`, body: `- doc: [[${docId}]]\n- path: \`${u.key}\` § ${s.heading}\n\n${s.text}`,
        grade: 'DICTIONARY', tier: c.tier, links: [{ to: docId, rel: 'part-of' }], meta: { path: u.key, heading: s.heading, order: i + 1 } });
    });
    return drafts;
  },
};
