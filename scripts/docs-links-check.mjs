#!/usr/bin/env node
// docs-links-check — every relative link in the repository's Markdown leads somewhere.
//  A reader follows links from the README into docs/, examples/ and the packages; a renamed file or a reworded heading
//  breaks them silently. For every Markdown file under the root (node_modules, dist, build output and .git skipped), each
//  `[text](target)` and `![alt](target)` outside fenced code whose target is not a URL must name a file or directory
//  that exists, and a `#anchor` on a Markdown target (or on the file itself) must match one of its headings, slugged the
//  way GitHub does it (lower case; letters, digits, spaces, `-` and `_` kept; spaces become `-`; a repeated heading
//  gets `-1`, `-2`, …).
//  In a git checkout the files are the Markdown the repository holds (tracked, or new and not ignored): a developer's
//  git-ignored notes and local knowledge bases are not part of what is published and must not change the result. Outside
//  a checkout (an exported copy) the directory is walked, so the check needs no git.
//  Usage: node scripts/docs-links-check.mjs [--root <dir>]     Prints each broken link as `file:line → target (why)`
//  and `N/N PASS` (or FAIL) over the links checked; exit 1 when any is broken, 2 on a usage error.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const at = argv.indexOf('--root');
if (at >= 0 && !argv[at + 1]) { console.error('docs-links-check: --root needs a directory'); process.exit(2); }
const ROOT = resolve(at >= 0 ? argv[at + 1] : join(dirname(fileURLToPath(import.meta.url)), '..'));
if (!existsSync(ROOT) || !statSync(ROOT).isDirectory()) { console.error(`docs-links-check: ${ROOT} is not a directory`); process.exit(2); }

const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'out']);
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
  const p = join(dir, d.name);
  if (d.isDirectory()) return SKIP_DIRS.has(d.name) ? [] : walk(p);
  return d.isFile() && d.name.endsWith('.md') ? [p] : [];
});

// Lines outside fenced code blocks (``` or ~~~), with their 1-based numbers.
const prose = (text) => {
  const out = []; let fence = null;
  text.split('\n').forEach((line, i) => {
    const m = /^\s*(```|~~~)/.exec(line);
    if (m) { if (!fence) fence = m[1]; else if (fence === m[1]) fence = null; return; }
    if (!fence) out.push([i + 1, line]);
  });
  return out;
};
const slug = (h) => h.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
const anchorCache = new Map();
const anchorsOf = (path) => {
  if (!anchorCache.has(path)) {
    const seen = new Map(), out = new Set();
    for (const [, line] of prose(readFileSync(path, 'utf8'))) {
      const m = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
      if (!m) continue;
      let s = slug(m[1].replace(/`/g, '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<[^>]+>/g, '').replace(/[*]/g, ''));
      const n = seen.get(s) ?? 0; seen.set(s, n + 1);
      if (n) s = `${s}-${n}`;
      out.add(s);
    }
    anchorCache.set(path, out);
  }
  return anchorCache.get(path);
};

const LINK = /!?\[(?:[^\][]|\[[^\]]*\])*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;
// `git ls-files` from ROOT when ROOT is the top of a checkout; anything else (no git, not a checkout, a subdirectory) walks.
const tracked = () => {
  try {
    const run = (args) => execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
    if (resolve(run(['rev-parse', '--show-toplevel']).trim()) !== ROOT) return null;
    return run(['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '*.md']).split('\0').filter(Boolean)
      .map((f) => join(ROOT, f)).filter((f) => existsSync(f) && statSync(f).isFile());
  } catch { return null; }
};
const files = (tracked() ?? walk(ROOT)).sort();
let total = 0;
const broken = [];
for (const abs of files) {
  const f = relative(ROOT, abs).split(sep).join('/');
  for (const [ln, raw] of prose(readFileSync(abs, 'utf8'))) {
    const line = raw.replace(/`[^`]*`/g, '');   // a link written inside a code span is an example, not a link
    for (const m of line.matchAll(LINK)) {
      const href = m[1];
      if (/^[a-z][a-z0-9+.-]*:/i.test(href)) continue;   // http:, https:, mailto: and other schemes
      total += 1;
      const hash = href.indexOf('#');
      const path = decodeURIComponent(hash >= 0 ? href.slice(0, hash) : href);
      const anchor = hash >= 0 ? decodeURIComponent(href.slice(hash + 1)) : undefined;
      const target = path ? resolve(dirname(abs), path) : abs;
      if (target !== ROOT && !target.startsWith(ROOT + sep)) { broken.push(`${f}:${ln} → ${href} (leaves the repository)`); continue; }
      if (!existsSync(target)) { broken.push(`${f}:${ln} → ${href} (no such file)`); continue; }
      if (anchor !== undefined && target.endsWith('.md') && statSync(target).isFile() && !anchorsOf(target).has(anchor)) {
        broken.push(`${f}:${ln} → ${href} (no such heading)`);
      }
    }
  }
}
for (const b of broken) console.log(`  ✗ ${b}`);
const pass = total - broken.length;
console.log(`docs links: ${files.length} Markdown files, ${pass}/${total} ${broken.length || !total ? 'FAIL' : 'PASS'}`);
process.exit(broken.length || !total ? 1 : 0);
