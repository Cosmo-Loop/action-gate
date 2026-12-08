// @cosmo-loop/action-gate core (ingest) — markdown (vault-format) KbStore. The files plus git are the source of truth. Zero dependencies. Never import adapters or host code (checked by scripts/build-check.mjs).
/******************************************************************************
 *  Path = <root>/<id>.md. The frontmatter is compatible with the knowledge loader (loadKB / parseNode):
 *    title / type / id / status / tier / source  (+ grade · source_ref · fingerprint · captured_at · method · evidence · stale ·
 *    verified_* · meta · links · updated_at)
 *  status = the grade in lower case (only `verified` is consumed as the factual axis today — grade-aware consumption is future work).
 *
 *  Format rules (what makes the store and the loader read a file the same way):
 *   · Every frontmatter value is one line: control characters and line terminators (CR, LF, NEL, LS, PS …) in a single-line field are
 *     folded to a space, so no value can start a new key. Structured values (source_ref, meta, links) are single-line JSON with those
 *     characters escaped, so they round-trip exactly.
 *   · parseFrontMatter is the one reader: CRLF and bare CR are line ends (as in the loader), duplicate keys keep the first value.
 *     The store additionally treats a file with a duplicated key as unreadable (and so refuses to overwrite it).
 *   · Links are authoritative in the `links` frontmatter key. A trailing '## Links' section with [[id]] lines is written for Obsidian
 *     graphs; on read exactly that generated section is removed, so a body with its own '## Links' heading round-trips unchanged.
 *   · Protection: a file whose status or grade says verified is VERIFIED to the store (hand-written nodes with only `status: verified`
 *     included). A file that exists but cannot be read as a node is never overwritten — upsert refuses with `unmanaged-file:<id>`.
 *   · A file whose grade is VERIFIED while the loader does not read its status as verified (a person lowered the status to withdraw
 *     the node, or removed it) is not a node the store manages: rewriting it would write `status: verified` back from the grade, so
 *     ingest would restore a verification a person took away. It is left as the person wrote it.
 *   · Indented lines are not keys (nested YAML belongs to the value above it), as in the loader — indented by any white space, NBSP and
 *     the ideographic space included.
 *   · A status the loader does not read as verified is not verified to the store either: 'Verified' or 'VERIFIED' without a VERIFIED
 *     grade is not citable for the loader, and reading it as VERIFIED made the next rewrite write `status: verified` — ingest promoting
 *     a node no person verified. Such a file is not one the store manages.
 *   · Files are read as the loader reads them (readNodeFile): only regular files, opened without blocking, at most 1 MiB. A FIFO or a
 *     device under the root used to stop the process in a synchronous read; such an entry is skipped by listIds, is no node to get,
 *     and is never overwritten by upsert.
 *   · `stale: true` written by the store carries `stale_by: ingest`. A stale flag without that mark was set by a person (in any truthy
 *     spelling): the file is not one the store manages, so ingest neither revives nor rewrites the node a person retired.
 *   · Writes are atomic: a temporary file in the same directory, then rename.
 ******************************************************************************/
import { existsSync, mkdirSync, readdirSync, realpathSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'fs';
import { dirname, join, relative, resolve, sep } from 'path';
import type { Grade, KbNodeRecord, KbStore, LinkDraft, Method } from './types';
import { foldLine, NODE_ID_RE } from './gate';
import { frontMatterKey, frontMatterValue, isStale, readNodeFile } from '../knowledge/kb';

const LINKS_HEADER = '## Links';
const GRADES: readonly Grade[] = ['DICTIONARY', 'VERIFIED', 'INFERRED', 'DRAFT'];
const METHODS: readonly Method[] = ['deterministic', 'observed', 'llm', 'human'];

/** A single-line frontmatter value: control characters and line terminators folded (the same fold the gate judges by). */
const oneLine = foldLine;
/** JSON on one line: JSON.stringify escapes U+0000–U+001F but not DEL, C1 controls or LS/PS — escape those too. */
function jsonLine(v: unknown): string {
  return JSON.stringify(v).replace(/[\u007f-\u009f\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
function normalizeEol(s: string): string { return s.replace(/\r\n?/g, '\n'); }

/** The generated trailing links section for a link list ('' when there are none). Shared by writer and reader. */
function linksTail(links: LinkDraft[]): string {
  return links.length ? `\n${LINKS_HEADER}\n${links.map((l) => `- ${oneLine(l.rel)}: [[${oneLine(l.to)}]]`).join('\n')}\n` : '';
}

/** A record as the text of its node file: front matter (one `key: value` per line), the body, and a generated `## Links`
 *  section when the node has links. `parseNodeFile` reads it back. Control characters in single-line fields are folded to a space. */
export function serializeNode(rec: KbNodeRecord): string {
  const links = (rec.links || []).map((l) => ({ to: l.to, rel: l.rel }));
  const fm: [string, string][] = [
    ['title', oneLine(rec.title)], ['type', oneLine(rec.type)], ['id', oneLine(rec.id)], ['status', oneLine(rec.grade).toLowerCase()],
    ['grade', oneLine(rec.grade)], ['tier', oneLine(rec.tier)],
    // `source` is the loader-compatible display form; `source_ref` is the exact pair (a connector id may itself contain ':').
    // A record read from a legacy file keeps its legacy form until it is promoted again, so its origin still matches.
    ...(rec.provenance.legacySource !== undefined
      ? [['source', oneLine(rec.provenance.legacySource)] as [string, string]]
      : [['source', oneLine(`${rec.provenance.sourceId}:${rec.provenance.unitKey}`)], ['source_ref', jsonLine([rec.provenance.sourceId, rec.provenance.unitKey])]] as [string, string][]),
    ['fingerprint', oneLine(rec.provenance.fingerprint)], ['captured_at', oneLine(rec.provenance.capturedAt)],
    ['method', oneLine(rec.provenance.method)],
  ];
  if (rec.provenance.evidence) fm.push(['evidence', oneLine(rec.provenance.evidence)]);
  // the mark says who set the flag: ingest revives only what it retired itself (see parseNodeFile)
  if (rec.stale) fm.push(['stale', 'true'], ['stale_by', 'ingest']);
  if (rec.verifiedBy) fm.push(['verified_by', oneLine(rec.verifiedBy)]);
  if (rec.verifiedAt) fm.push(['verified_at', oneLine(rec.verifiedAt)]);
  if (rec.meta && Object.keys(rec.meta).length) fm.push(['meta', jsonLine(rec.meta)]); // extractor extras (e.g. the original frontmatter)
  fm.push(['links', jsonLine(links)]); // always written: its presence tells the reader that no legacy links section is to be parsed
  fm.push(['updated_at', oneLine(rec.updatedAt)]);
  const body = normalizeEol(String(rec.body ?? ''));
  return `---\n${fm.map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n${body}\n${linksTail(links)}`;
}

/** What `parseFrontMatter` returns. */
export interface FrontMatter {
  /** Keys and trimmed values; for a duplicated key the first value wins. */
  fm: Record<string, string>;
  /** Keys that appeared more than once; `'?'` when the block uses YAML's explicit-key form, which is not read. */
  duplicates: string[];
  /** Everything after the closing '---' line, line ends normalised to LF. */
  body: string;
}

/**
 * The frontmatter reader — the same semantics the knowledge loader needs: a leading BOM is ignored, CRLF and bare CR are line ends,
 * a line is `key: value` split at the first ':', an indented line is not a key, duplicate keys keep the first value (and are
 * reported). null when the file has no frontmatter block.
 */
export function parseFrontMatter(raw: string): FrontMatter | null {
  const m = normalizeEol(String(raw ?? '').replace(/^\uFEFF/, '')).match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) return null;
  const fm: Record<string, string> = Object.create(null);
  const duplicates: string[] = [];
  for (const line of m[1].split('\n')) {
    // YAML's explicit-key form ('? status' / ': draft') is not read by this flat reader or by the loader; a file that uses it is
    //  reported as carrying the duplicate '?', so the store does not manage it (and never rewrites it as verified)
    if (/^[?:](?:\s|$)/.test(line)) { if (!duplicates.includes('?')) duplicates.push('?'); continue; }
    const i = line.indexOf(':');
    if (i <= 0 || /^\s/.test(line)) continue; // an indented line (any white space) is part of a nested value, never a key
    const k = frontMatterKey(line.slice(0, i)); // "status" and status are one key, as in the loader and in YAML
    if (Object.prototype.hasOwnProperty.call(fm, k)) { if (!duplicates.includes(k)) duplicates.push(k); continue; }
    fm[k] = line.slice(i + 1).trim();
  }
  return { fm, duplicates, body: m[2] };
}

function parseJson(v: string | undefined): unknown { if (v === undefined) return undefined; try { return JSON.parse(v); } catch { return undefined; } }
function parseMeta(v?: string): Record<string, unknown> | undefined { const o = parseJson(v); return o && typeof o === 'object' && !Array.isArray(o) ? o as Record<string, unknown> : undefined; }

/** Links of a file written before the `links` key existed: only a trailing '## Links' section made of link lines counts. */
function legacyLinks(body: string): { body: string; links: LinkDraft[] } {
  const lines = body.split('\n');
  for (let h = lines.length - 1; h >= 0; h--) {
    if (lines[h] !== LINKS_HEADER) continue;
    const tail = lines.slice(h + 1);
    const links: LinkDraft[] = [];
    let clean = true;
    for (const line of tail) {
      if (!line.trim()) continue;
      const mm = line.match(/^- ([^:\]]+): \[\[([^\]]+)\]\]$/);
      if (!mm) { clean = false; break; }
      links.push({ rel: mm[1].trim(), to: mm[2].trim() });
    }
    if (!clean || !links.length) return { body, links: [] };
    return { body: lines.slice(0, h).join('\n').replace(/\n+$/, ''), links };
  }
  return { body, links: [] };
}

/**
 * Read a node file. null when the file is not a node this store can manage: no frontmatter, a duplicated key, no id, an unknown grade
 * or method, a missing method on a non-verified node, or malformed links. A file whose `status` is verified is returned as VERIFIED
 * even when its grade disagrees or is missing, so ingest's protection sees it. A file whose grade is VERIFIED but whose status the
 * loader does not read as verified is null: a person withdrew it (or never verified it), and the store must not write it back as
 * verified. `stale` is read as the loader reads it (true, yes, on, 1 in any case, quoted or not). A file flagged stale without the
 * `stale_by: ingest` mark that the store writes is null too: a person retired the node by hand, and ingest must neither revive it
 * nor rewrite it — the person's mark stays until a person removes it.
 */
export function parseNodeFile(raw: string): KbNodeRecord | null {
  const parsed = parseFrontMatter(raw);
  if (!parsed || parsed.duplicates.length) return null;
  const { fm } = parsed;
  if (!fm.id) return null;
  const stale = isStale(frontMatterValue('stale', fm.stale ?? ''));
  if (stale && frontMatterValue('stale_by', fm.stale_by ?? '') !== 'ingest') return null;
  const status = (fm.status || '').toLowerCase();
  if (fm.grade && !GRADES.includes(fm.grade as Grade)) return null;
  // a status that says verified in another case is not verified to the loader; the store must not make it so by rewriting the file
  if (status === 'verified' && fm.status !== 'verified' && fm.grade !== 'VERIFIED') return null;
  // What the loader will read: only exactly 'verified' (after unquoting and comment removal) is citable. A VERIFIED grade the
  //  loader does not see as verified is a withdrawal (or an unfinished hand edit) — rewriting the file would undo it.
  if (fm.grade === 'VERIFIED' && frontMatterValue('status', fm.status ?? '') !== 'verified') return null;
  const grade: Grade | undefined = status === 'verified' || fm.grade === 'VERIFIED' ? 'VERIFIED' : (fm.grade as Grade | undefined);
  if (!grade) return null; // a hand-written vault note that is neither verified nor graded is outside this store's jurisdiction
  if (fm.method && !METHODS.includes(fm.method as Method)) return null;
  const method: Method | undefined = (fm.method as Method | undefined) || (grade === 'VERIFIED' ? 'human' : undefined);
  if (!method) return null;

  let sourceId = '', unitKey = '';
  let legacySource: string | undefined;
  const ref = parseJson(fm.source_ref);
  if (fm.source_ref !== undefined) {
    if (!Array.isArray(ref) || ref.length !== 2 || typeof ref[0] !== 'string' || typeof ref[1] !== 'string') return null;
    [sourceId, unitKey] = ref;
  } else if (fm.source) {
    const [s, ...rest] = fm.source.split(':'); // legacy files: ambiguous when the source id itself contains ':'
    sourceId = s; unitKey = rest.join(':'); legacySource = fm.source;
  }

  let body = parsed.body;
  let links: LinkDraft[];
  if (fm.links !== undefined) {
    const arr = parseJson(fm.links);
    if (!Array.isArray(arr) || !arr.every((l) => l && typeof l === 'object' && typeof l.to === 'string' && typeof l.rel === 'string')) return null;
    links = arr.map((l) => ({ to: l.to, rel: l.rel }));
    const tail = linksTail(links);
    if (tail && body.endsWith(tail)) body = body.slice(0, -tail.length);
    if (body.endsWith('\n')) body = body.slice(0, -1);
  } else {
    if (body.endsWith('\n')) body = body.slice(0, -1);
    ({ body, links } = legacyLinks(body));
  }

  return {
    id: fm.id, type: fm.type || 'note', title: fm.title || fm.id, body,
    // A file without a tier has no tier — the same reading as the knowledge loader. Defaulting it to a public tier here would turn
    // a hand-written note that forgot its tier into a public one the next time the store rewrites the file (stale mark, promotion).
    grade, tier: fm.tier || '', links,
    provenance: { sourceId, unitKey, fingerprint: fm.fingerprint || '', capturedAt: fm.captured_at || '', method, evidence: fm.evidence,
      ...(legacySource !== undefined ? { legacySource } : {}) },
    stale, updatedAt: fm.updated_at || '', verifiedBy: fm.verified_by, verifiedAt: fm.verified_at,
    meta: parseMeta(fm.meta),
  };
}

/** The text of a node file, or null when it is not one the store reads: not a regular file (a FIFO, a device), larger than the
 *  loader's bound, gone, or — judged on the open file — outside the store's real root (a link swapped in after pathOf checked the
 *  name is not followed out). Other errors (no permission) are thrown, as before. */
function readText(p: string, root: string): string | null {
  try {
    const r = readNodeFile(p, undefined, root);
    return 'text' in r ? r.text : null;
  } catch (e) {
    if (e && typeof e === 'object' && (e as { code?: unknown }).code === 'ENOENT') return null;
    throw e;
  }
}

/** A `KbStore` over a directory of markdown files, one per node at `<root>/<id>.md` — the format `loadKB` reads. The files
 *  (and whatever version control holds them) are the source of truth. Reads and writes are synchronous file operations behind
 *  the asynchronous interface; a write is atomic (temporary file, then rename). The constructor creates the root when it is missing. */
export class MarkdownKbStore implements KbStore {
  private readonly absRoot: string;
  private readonly realRoot: string;
  constructor(
    /** The directory that holds the node files. */
    readonly root: string,
  ) { mkdirSync(root, { recursive: true }); this.absRoot = resolve(root); this.realRoot = realpathSync(root); }

  /** The file of a node. Throws `bad-id:<id>` for anything that is not a node id — no read, write or delete can leave the root,
   *  neither lexically ('..') nor through a symbolic link inside the root that points outside it (checked on the deepest part of the
   *  path that exists, so it holds for directories created later too). */
  pathOf(id: string): string {
    if (typeof id !== 'string' || !NODE_ID_RE.test(id)) throw new Error(`bad-id:${String(id)}`);
    const p = join(this.root, `${id}.md`);
    if (!resolve(p).startsWith(this.absRoot + sep)) throw new Error(`bad-id:${id}`);
    if (!this.confined(p)) throw new Error(`bad-id:${id}`);
    return p;
  }
  private confined(p: string): boolean {
    let cur = resolve(p);
    for (;;) {
      let real: string | undefined;
      try { real = realpathSync(cur); } catch { real = undefined; } // missing (or a dangling link): look at the parent
      if (real !== undefined) return real === this.realRoot || real.startsWith(this.realRoot + sep);
      if (cur === this.absRoot) return true;
      const up = dirname(cur);
      if (up === cur) return false;
      cur = up;
    }
  }
  private validId(id: string): boolean { try { this.pathOf(id); return true; } catch { return false; } }

  /** null when the id is not a node id, the file is missing, or the file is not a node this store can manage (or names another id). */
  async get(id: string) {
    if (!this.validId(id)) return null;
    const p = this.pathOf(id);
    if (!existsSync(p)) return null;
    const text = readText(p, this.realRoot);
    const rec = text === null ? null : parseNodeFile(text);
    return rec && rec.id === id ? rec : null;
  }

  /** Write atomically. Refuses (`unmanaged-file:<id>`) to replace an existing file it cannot read as this node — a hand-written,
   *  corrupt or foreign file is a person's to resolve, never ingest's to overwrite. */
  async upsert(rec: KbNodeRecord) {
    const p = this.pathOf(rec.id);
    if (existsSync(p)) {
      const text = readText(p, this.realRoot);
      const cur = text === null ? null : parseNodeFile(text);
      if (!cur || cur.id !== rec.id) throw new Error(`unmanaged-file:${rec.id}`);
    }
    mkdirSync(dirname(p), { recursive: true });
    if (!this.confined(dirname(p))) throw new Error(`bad-id:${rec.id}`); // a link swapped in between the check and the mkdir
    const tmp = `${p}.${process.pid}.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.tmp`;
    try {
      writeFileSync(tmp, serializeNode(rec), 'utf8');
      renameSync(tmp, p);
    } catch (e) {
      try { unlinkSync(tmp); } catch { /* already gone */ }
      throw e;
    }
  }
  /** Flag a node stale and rewrite its file. A missing or unreadable file is left alone; an invalid id throws `bad-id:<id>`. */
  async markStale(id: string, at: string) {
    this.pathOf(id);
    const rec = await this.get(id);
    if (rec) await this.upsert({ ...rec, stale: true, updatedAt: at });
  }
  /** Delete the file and prune parent directories that became empty (the root is kept). */
  async delete(id: string) {
    const p = this.pathOf(id);
    if (!existsSync(p)) return false;
    unlinkSync(p);
    let d = dirname(p);
    while (d !== this.root && d.startsWith(this.root) && existsSync(d) && readdirSync(d).length === 0) { rmdirSync(d); d = dirname(d); }
    return true;
  }
  /** Ids of the node files under the root. A file whose frontmatter id differs from its path is skipped (get could not find it),
   *  as are entries that vanish or dangle mid-walk and files reached through a link that leaves the root; a directory link that leaves
   *  the root is not walked at all. */
  async listIds() {
    const ids: string[] = [];
    const walked = new Set<string>(); // real directories: a link back to an ancestor is walked once, not until the path is too long
    const walk = (dir: string) => {
      if (!existsSync(dir)) return;
      let real: string;
      try { real = realpathSync(dir); } catch { return; }
      // a directory link that leaves the root is not walked: its files could never be ids, and walking it read a foreign tree
      if (real !== this.realRoot && !real.startsWith(this.realRoot + sep)) return;
      if (walked.has(real)) return;
      walked.add(real);
      for (const e of readdirSync(dir)) {
        const p = join(dir, e);
        const st = statSync(p, { throwIfNoEntry: false });
        if (!st) continue;
        if (st.isDirectory()) walk(p);
        else if (e.endsWith('.md')) {
          const pathId = relative(this.root, p).slice(0, -3).split(sep).join('/');
          if (!this.validId(pathId)) continue; // not an id, or reached through a link that leaves the root: never read
          const text = readText(p, this.realRoot);
          const rec = text === null ? null : parseNodeFile(text);
          if (rec && rec.id === pathId) ids.push(rec.id);
        }
      }
    };
    walk(this.root);
    return ids;
  }
  /** Load everything (for graphs and listings). */
  async all(): Promise<KbNodeRecord[]> {
    const out: KbNodeRecord[] = [];
    for (const id of await this.listIds()) { const r = await this.get(id); if (r) out.push(r); }
    return out;
  }
  /** The node's file path relative to the root. Throws `bad-id:<id>` like `pathOf`. */
  relPath(id: string) { return relative(this.root, this.pathOf(id)); }
}
