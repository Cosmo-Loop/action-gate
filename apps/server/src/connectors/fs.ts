/** FsConnector — captures a directory tree file by file (domain-agnostic). include/exclude are regular expressions. */
import { lstatSync, readdirSync, readFileSync, type Dirent } from 'node:fs';
import { join, relative } from 'node:path';
import type { SourceConnector, SourceUnit } from '@cosmo-loop/action-gate/ingest';

export interface FsSourceDef {
  id: string; kind: 'fs'; tier: string; ns: string; root: string; include?: string[]; exclude?: string[]; note?: string;
  /** Knowledge partition (domain). Nodes of the same domain share one store root. */
  domain?: string;
  /** Ids of peer sources sharing the same root/ns — their files are also candidates when resolving document links ([[..]])
   *  (the seam that keeps cross-domain links alive when partitions split. The gate verifies existence via externalIds). */
  linkPeers?: string[];
  /** Extractor ids to apply to this source (omitted = the 4 defaults). Specialized extractors (plsql, vb-form, screen-map) run only when listed */
  extractors?: string[];
  /** On demand only (excluded from run-all and partition runs) — costly sources such as LLM extraction */
  ondemand?: boolean;
  /** What the config-file extractor stores: 'shape' (default — keys and structure, no values) or 'raw' (the text, passed
   *  through secret redaction). Raw is an explicit opt-in because node bodies reach the KB readers and the model provider. */
  configText?: 'shape' | 'raw';
}

export class FsConnector implements SourceConnector {
  readonly kind = 'fs';
  readonly id: string; readonly tier: string; readonly ns: string; readonly root: string;
  readonly configText: 'shape' | 'raw';
  private inc: RegExp[]; private exc: RegExp[];
  private peers: FsConnector[] = [];
  private only: Set<string> | null = null;
  /** Restrict capture to a subset of keys (partial run). keys()/linkKeys() are unchanged (link resolution stays whole) */
  setOnly(keys: string[] | null) { this.only = keys?.length ? new Set(keys) : null; }
  constructor(def: FsSourceDef, rootAbs: string) {
    this.id = def.id; this.tier = def.tier; this.ns = def.ns; this.root = rootAbs;
    this.configText = def.configText === 'raw' ? 'raw' : 'shape';
    this.inc = (def.include || []).map((p) => new RegExp(p));
    this.exc = (def.exclude || ['node_modules']).map((p) => new RegExp(p));
  }
  setPeers(peers: FsConnector[]) { this.peers = peers; }
  /** Peer source connectors (with ns and root) — for resolving relative imports that leave the root to a peer's id */
  peerConnectors(): readonly FsConnector[] { return this.peers; }
  /** Map an absolute path outside the root to a peer's (ns, key) — null when no peer contains it */
  resolveInPeers(absPath: string): { ns: string; key: string } | null {
    for (const p of this.peers) {
      const rel = relative(p.root, absPath).replace(/\\/g, '/');
      if (rel.startsWith('..') || rel.startsWith('/')) continue;
      if (p.accepts(rel)) return { ns: p.ns, key: rel };
    }
    return null;
  }
  /** Link-resolution candidate keys = own keys ∪ peer keys (extractors only — capture scope is own keys) */
  linkKeys(): string[] {
    if (!this.peers.length) return this.keys();
    return [...new Set([...this.keys(), ...this.peers.flatMap((p) => p.keys())])].sort();
  }
  accepts(rel: string) { return (!this.inc.length || this.inc.some((r) => r.test(rel))) && !this.exc.some((r) => r.test(rel)); }
  /**
   * Is `rel` one of the keys keys() would list? The same rules, checked along the one path instead of walking the tree:
   * no empty, '.' or '..' segment, no component excluded, no component a symbolic link, every directory a directory, the file a
   * regular file that passes include/exclude. A reader that serves keys (sourceRead) uses this, so it shows exactly the view
   * that ingestion captures — a link inside the root cannot alias an excluded file, and a directory pattern in `exclude`
   * hides the whole subtree, as it does for the walk.
   */
  contains(rel: string): boolean {
    if (typeof rel !== 'string' || !rel) return false;
    const segs = rel.split('/');
    if (segs.some((x) => x === '' || x === '.' || x === '..')) return false;
    let dir = this.root;
    for (let i = 0; i < segs.length; i++) {
      const sub = segs.slice(0, i + 1).join('/');
      if (this.exc.some((r) => r.test(sub))) return false;
      dir = join(dir, segs[i]);
      let st; try { st = lstatSync(dir); } catch { return false; }
      if (st.isSymbolicLink()) return false;
      if (i < segs.length - 1 ? !st.isDirectory() : !st.isFile()) return false;
    }
    return this.accepts(rel);
  }
  /** Entries left out of the last keys()/capture() pass and why — symbolic links, unreadable directories or files */
  skipped: { key: string; reason: string }[] = [];
  /**
   * Walk the tree without following symbolic links: a link can point outside the root (its target would be copied into
   * the knowledge base, a view sourceRead refuses), dangle, or loop. Links are skipped and reported, not followed.
   * One unreadable entry is skipped and reported; only a missing or unreadable ROOT fails the source.
   */
  keys(): string[] {
    const out: string[] = [];
    const skipped: { key: string; reason: string }[] = [];
    const walk = (dir: string, isRoot: boolean) => {
      let entries: Dirent[];
      try { entries = readdirSync(dir, { withFileTypes: true }); }
      catch (e) { if (isRoot) throw e; skipped.push({ key: relative(this.root, dir).replace(/\\/g, '/'), reason: `unreadable directory: ${(e as NodeJS.ErrnoException).code ?? 'error'}` }); return; }
      for (const e of entries) {
        const p = join(dir, e.name); const rel = relative(this.root, p).replace(/\\/g, '/');
        if (this.exc.some((r) => r.test(rel))) continue;
        if (e.isSymbolicLink()) { skipped.push({ key: rel, reason: 'symlink (not followed)' }); continue; }
        if (e.isDirectory()) walk(p, false);
        else if (e.isFile() && this.accepts(rel)) out.push(rel);
      }
    };
    walk(this.root, true);
    this.skipped = skipped;
    return out.sort();
  }
  async *capture(): AsyncIterable<SourceUnit> {
    for (const rel of this.keys()) {
      if (this.only && !this.only.has(rel)) continue;
      let content: string;
      // lstat again at read time: an entry replaced by a link after the walk is not followed either
      try { if (!lstatSync(join(this.root, rel)).isFile()) throw new Error('not a regular file'); content = readFileSync(join(this.root, rel), 'utf8'); }
      catch (e) { this.skipped.push({ key: rel, reason: `unreadable file: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}` }); continue; }
      yield { key: rel, kind: 'file', content, meta: { ext: rel.split('.').pop() } };
    }
  }
}
