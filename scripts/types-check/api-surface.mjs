/**
 * api-surface — the published surface of @cosmo-loop/action-gate is exactly what the documents say it is.
 *
 *  Every name an entry point exports is a contract from 1.0 on, so three things must not drift apart:
 *    the built declarations (packages/core/dist — what a consumer's compiler sees),
 *    the built modules     (what `require` / `import` hand out at run time),
 *    the documents          (docs/API.md and packages/core/README.md — what a person reads).
 *  A name that is exported but not documented is a contract nobody wrote down; a name that is documented but not exported
 *  breaks the first line a reader copies. Both directions are checked for every entry point.
 *
 *  Checks:
 *   [1] package.json `exports` lists exactly the documented entry points, each with `types` and `default`, and the files exist;
 *       casbin, which only the pdp entry needs, is an optional peer dependency.
 *   [2] Per entry: the run-time exports equal the value exports of the declarations — through `require` and through `import`.
 *   [3] No name is exported from two entry points (the list of deliberate exceptions is below).
 *   [4] Every exported declaration, and every member of an exported interface or class, has a documentation comment.
 *   [5] No `any` in an exported declaration, apart from the generic defaults listed below.
 *   [6] Per entry and per document: the documented names equal the exported names.
 *   [7] Modules behind the entry points cannot be imported by path.
 *   [8] A consumer compiled against the built package (consumer-dist.ts, module resolution nodenext) type-checks, and so
 *       does the usage example of packages/core/README.md, exactly as printed there.
 *   [9] The tarball `npm pack` would publish carries every entry point's files, the README, and LICENSE and NOTICE equal to
 *       the repository's; the README links to nothing by a relative path that the tarball does not carry (the README is the
 *       package's page on the registry and a file in node_modules — `../../docs/…` leads nowhere from either).
 *  [10] The documents a host author follows (README and overview in both languages, the host contract, the limits, the host guide, the
 *       design and models pages) import only entry points that exist, and every `Deps.x`, `ctx.x`, `RunAgentOptions.x` or
 *       `RunCopilotOptions.x` they name is a member of that interface (`ctx` is `Ctx`) in the built package — a renamed hook
 *       or option cannot survive in prose.
 *
 *  How a document names an export: inside the part of the document that belongs to an entry — it starts at a heading that
 *  carries the entry's specifier in a code span and ends at the next heading of the same or a higher level — a name is
 *  documented by the first code span in the first column of a table row, or by any code span in a paragraph that starts with
 *  `Values:` or `Types:`. The identifier at the start of the code span is the name (`runHandler(def, input, …)` documents
 *  `runHandler`).
 *
 *  Needs the built package: run `npm run build` first.
 *  Run (repo root): node scripts/types-check/api-surface.mjs      Output 'N/N PASS' + exit 0/1.
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, posix } from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const CORE = join(root, 'packages', 'core');
const PKG = '@cosmo-loop/action-gate';
const require = createRequire(import.meta.url);

/** The entry points, as a consumer writes them. */
const ENTRIES = ['.', './pdp', './ingest', './advise', './cite'];
const specifier = (e) => (e === '.' ? PKG : `${PKG}/${e.slice(2)}`);

/** Names deliberately exported from more than one entry: a type both entries' signatures mention. */
const SHARED = new Set(['PgQuery']);

/** `any` that stays, by declaration name: a generic default the caller overrides, never a value the gate produced.
 *   Ctx · Deps · PgQuery   `<T = any>` — the row type of the host's own query function is the caller's statement
 *   HandlerDef · defineHandler · runHandler   the input type parameter of a handler — a handler of any input type is accepted */
const ANY_ALLOWED = new Set(['Ctx', 'Deps', 'PgQuery', 'HandlerDef', 'defineHandler', 'runHandler']);

let pass = 0, tot = 0;
const chk = (label, ok, detail = '') => { tot++; if (ok) pass++; console.log(`  ${ok ? '✅' : '❌'} ${label}${!ok && detail ? '   → ' + detail : ''}`); };
const list = (xs, max = 12) => { const a = [...xs].sort(); return a.length > max ? `${a.slice(0, max).join(', ')} … (+${a.length - max})` : a.join(', '); };

const pkg = JSON.parse(readFileSync(join(CORE, 'package.json'), 'utf8'));
if (!existsSync(join(CORE, 'dist', 'index.d.ts'))) {
  console.log('  ❌ packages/core/dist is missing — run `npm run build` first\n\n0/1 PASS');
  process.exit(1);
}

// ── [1] package.json exports ────────────────────────────────────────────────
console.log('[1] package.json exports');
const declared = Object.keys(pkg.exports ?? {}).filter((k) => k !== './package.json');
chk(`the entry points are exactly ${ENTRIES.map(specifier).join(' · ')}`, declared.length === ENTRIES.length && ENTRIES.every((e) => declared.includes(e)), `package.json has: ${declared.join(', ')}`);
const dts = {};
for (const e of ENTRIES) {
  const x = pkg.exports?.[e] ?? {};
  const ok = typeof x.types === 'string' && typeof x.default === 'string' && existsSync(join(CORE, x.types)) && existsSync(join(CORE, x.default));
  chk(`${specifier(e)} has types + default, and both files are built`, ok, JSON.stringify(x));
  dts[e] = typeof x.types === 'string' ? join(CORE, x.types) : '';
}
chk('main / types name the root entry', pkg.main === 'dist/index.js' && pkg.types === 'dist/index.d.ts', `${pkg.main} · ${pkg.types}`);
// casbin is needed by the pdp entry alone: as a regular dependency every consumer would install it (and inherit its advisories)
chk('casbin is an optional peer dependency, not a dependency', !pkg.dependencies?.casbin && !!pkg.peerDependencies?.casbin && pkg.peerDependenciesMeta?.casbin?.optional === true, JSON.stringify({ dependencies: pkg.dependencies, peerDependenciesMeta: pkg.peerDependenciesMeta }));

// ── the declarations, read the way a consumer's compiler reads them ─────────
const options = { module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, target: ts.ScriptTarget.ES2022, strict: true, noEmit: true, skipLibCheck: false, types: ['node'] };
const program = ts.createProgram(Object.values(dts).filter(Boolean), options);
const checker = program.getTypeChecker();

/** name → { value: boolean, decls: Declaration[] } for one entry */
function exportsOf(file) {
  const sf = program.getSourceFile(file);
  const mod = sf && checker.getSymbolAtLocation(sf);
  const out = new Map();
  if (!mod) return out;
  for (const sym of checker.getExportsOfModule(mod)) {
    const target = sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
    out.set(sym.getName(), { value: (target.flags & ts.SymbolFlags.Value) !== 0, decls: target.getDeclarations() ?? [], symbol: target });
  }
  return out;
}
const surface = Object.fromEntries(ENTRIES.map((e) => [e, exportsOf(dts[e])]));

// ── [2] run time = declarations ─────────────────────────────────────────────
console.log('\n[2] what the modules export at run time is what the declarations say');
for (const e of ENTRIES) {
  const want = [...surface[e]].filter(([, x]) => x.value).map(([n]) => n).sort();
  let cjs = [], esm = [], err = '';
  try {
    cjs = Object.keys(require(specifier(e))).sort();
    esm = Object.keys(await import(specifier(e))).filter((k) => k !== 'default' && k !== 'module.exports' && k !== '__esModule').sort();
  } catch (x) { err = String(x?.message ?? x); }
  const same = (a) => a.length === want.length && a.every((n, i) => n === want[i]);
  const diff = (a) => `missing: ${list(want.filter((n) => !a.includes(n)))} · extra: ${list(a.filter((n) => !want.includes(n)))}`;
  chk(`${specifier(e)}: require() exports the ${want.length} declared values`, !err && same(cjs), err || diff(cjs));
  chk(`${specifier(e)}: import exposes the same names (ESM named imports work)`, !err && same(esm), err || diff(esm));
}

// ── [3] one home per name ───────────────────────────────────────────────────
console.log('\n[3] a name is exported from one entry point');
const homes = new Map();
for (const e of ENTRIES) for (const n of surface[e].keys()) homes.set(n, [...(homes.get(n) ?? []), e]);
const twice = [...homes].filter(([n, es]) => es.length > 1 && !SHARED.has(n)).map(([n, es]) => `${n} (${es.map(specifier).join(', ')})`);
chk('no name is exported from two entry points', twice.length === 0, twice.join(' · '));
chk(`the shared names are still shared (${[...SHARED].join(', ')})`, [...SHARED].every((n) => (homes.get(n) ?? []).length > 1), [...SHARED].filter((n) => (homes.get(n) ?? []).length < 2).join(', '));

// ── [4] documentation comments, [5] no `any` ────────────────────────────────
const hasDoc = (node) => (ts.getJSDocCommentsAndTags(node) ?? []).some((d) => ts.isJSDoc(d) && String(ts.getTextOfJSDocComment(d.comment) ?? '').trim().length > 0);
/** A variable's comment sits on its statement, an overload's on any of its declarations */
const docOwner = (d) => (ts.isVariableDeclaration(d) ? d.parent.parent : d);
const undocumented = [], undocumentedMembers = [], anys = [];
let declCount = 0, memberCount = 0;
const seen = new Set();
for (const e of ENTRIES) {
  for (const [name, x] of surface[e]) {
    if (seen.has(x.symbol)) continue;
    seen.add(x.symbol);
    declCount++;
    if (!x.decls.some((d) => hasDoc(docOwner(d)))) undocumented.push(`${specifier(e)} ${name}`);
    for (const d of x.decls) {
      // members a consumer reads or implements: properties and methods of interfaces and classes (private ones are not surface)
      if (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) {
        // a class that implements an exported interface inherits that interface's comments for the members it implements
        const inherited = new Set((d.heritageClauses ?? []).filter((h) => h.token === ts.SyntaxKind.ImplementsKeyword)
          .flatMap((h) => h.types).flatMap((t) => checker.getTypeAtLocation(t).getProperties().map((p) => p.getName())));
        for (const m of d.members) {
          if (!m.name || ts.isIndexSignatureDeclaration(m) || inherited.has(m.name.getText())) continue;
          if (ts.canHaveModifiers(m) && (ts.getModifiers(m) ?? []).some((mod) => mod.kind === ts.SyntaxKind.PrivateKeyword)) continue;
          memberCount++;
          if (!hasDoc(m)) undocumentedMembers.push(`${name}.${m.name.getText()}`);
        }
      }
      const visit = (n) => {
        if (n.kind === ts.SyntaxKind.AnyKeyword && !ANY_ALLOWED.has(name)) anys.push(`${name}: ${n.parent.getText().replace(/\s+/g, ' ').slice(0, 70)}`);
        ts.forEachChild(n, visit);
      };
      visit(d);
    }
  }
}
console.log('\n[4] every exported declaration says what it is');
chk(`all ${declCount} exported declarations have a documentation comment`, undocumented.length === 0, list(undocumented, 40));
chk(`all ${memberCount} members of exported interfaces and classes have one`, undocumentedMembers.length === 0, list(undocumentedMembers, 200));
console.log('\n[5] no `any` in the exported declarations');
chk(`none besides the generic defaults of ${[...ANY_ALLOWED].join(', ')}`, anys.length === 0, list(anys, 30));

// ── [6] documents = declarations ────────────────────────────────────────────
/** entry → Set of names the document gives it */
function documented(path) {
  const lines = readFileSync(join(root, path), 'utf8').split('\n');
  const out = Object.fromEntries(ENTRIES.map((e) => [e, new Set()]));
  const bySpec = new Map(ENTRIES.map((e) => [specifier(e), e]));
  let cur = null, level = 0, fenced = false;
  const take = (text, all) => { for (const m of text.matchAll(/`([^`]+)`/g)) { const id = m[1].match(/^[A-Za-z_$][\w$]*/); if (id) out[cur].add(id[0]); if (!all) break; } };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^```/.test(line)) { fenced = !fenced; continue; }
    if (fenced) continue;
    const h = line.match(/^(#{2,6})\s+(.*)$/);
    if (h) {
      const named = [...h[2].matchAll(/`([^`]+)`/g)].map((m) => bySpec.get(m[1])).find(Boolean);
      if (named) { cur = named; level = h[1].length; }
      else if (cur && h[1].length <= level) cur = null;
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('|')) {
      const cells = line.split(/(?<!\\)\|/); // an escaped pipe is cell content
      const isRule = /^\s*:?-{3,}/.test(cells[1] ?? '');
      const isHead = /^\s*\|?\s*:?-{3,}/.test(lines[i + 1] ?? '');
      if (!isRule && !isHead) take(cells[1] ?? '', false);
    } else if (/^(?:Values|Types):/.test(line)) take(line, true);
  }
  return out;
}
let n = 6;
for (const doc of ['docs/API.md', 'packages/core/README.md']) {
  console.log(`\n[${n}] ${doc} documents exactly what is exported`);
  const docd = documented(doc);
  for (const e of ENTRIES) {
    const have = new Set(surface[e].keys());
    const missing = [...have].filter((x) => !docd[e].has(x));
    const ghosts = [...docd[e]].filter((x) => !have.has(x));
    chk(`${specifier(e)}: every export is documented (${have.size})`, missing.length === 0, list(missing, 40));
    chk(`${specifier(e)}: nothing is documented that is not exported`, ghosts.length === 0, list(ghosts, 40));
  }
}

// ── [7] nothing behind the entry points ─────────────────────────────────────
console.log('\n[7] modules behind the entry points are not importable');
let deep = '';
try { require(`${PKG}/dist/runtime/runtime.js`); deep = 'resolved'; } catch (x) { deep = String(x?.code ?? x); }
chk(`require('${PKG}/dist/runtime/runtime.js') is refused by the exports map`, deep === 'ERR_PACKAGE_PATH_NOT_EXPORTED', deep);

// ── [8] a consumer of the built package ─────────────────────────────────────
console.log('\n[8] a consumer compiled against the built package');
const consumer = join(here, 'consumer-dist.ts');
const cp = ts.createProgram([consumer], options);
const diags = ts.getPreEmitDiagnostics(cp).map((d) => `${d.file ? `${d.file.fileName.replace(root + '/', '')}:${d.file.getLineAndCharacterOfPosition(d.start ?? 0).line + 1} ` : ''}${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
const resolved = cp.getSourceFiles().some((f) => f.fileName.includes('/packages/core/dist/index.d.ts'));
chk('it resolves the package through its exports map to the built declarations', resolved);
chk('consumer-dist.ts type-checks (and each expected error is an error)', diags.length === 0, diags.slice(0, 6).join(' · '));
// The first thing a newcomer copies: the README's usage example, compiled as it is printed (a virtual file next to this script,
// so the package resolves the same way).
const readme = readFileSync(join(CORE, 'README.md'), 'utf8');
const usage = readme.slice(readme.search(/^## Usage\s*$/m));
const example = usage.match(/```ts\n([\s\S]*?)\n```/)?.[1] ?? '';
const virtual = join(here, '__readme-usage.ts');
const host = ts.createCompilerHost(options);
const real = { fileExists: host.fileExists, readFile: host.readFile, getSourceFile: host.getSourceFile };
host.fileExists = (f) => f === virtual || real.fileExists(f);
host.readFile = (f) => (f === virtual ? example : real.readFile(f));
host.getSourceFile = (f, lang, ...rest) => (f === virtual ? ts.createSourceFile(f, example, lang, true) : real.getSourceFile(f, lang, ...rest));
const exDiags = ts.getPreEmitDiagnostics(ts.createProgram([virtual], options, host)).map((d) => `README usage line ${d.file ? d.file.getLineAndCharacterOfPosition(d.start ?? 0).line + 1 : '?'}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
chk('the usage example of packages/core/README.md type-checks as printed', example.length > 0 && exDiags.length === 0, example ? exDiags.slice(0, 6).join(' · ') : 'no ```ts block under "## Usage"');
chk('… and it puts a person between the proposal and runHandler', /confirmWithPerson\(turn\.pendingAction\)[\s\S]*runHandler\(/.test(example) && !/runHandler\([\s\S]*confirmWithPerson\(turn/.test(example));

// ── [9] what would be published ─────────────────────────────────────────────
console.log('\n[9] the tarball npm would publish');
const packed = spawnSync('npm', ['pack', '--dry-run', '--ignore-scripts', '--json'], { cwd: CORE, encoding: 'utf8' });
let files = null;
try { files = JSON.parse(packed.stdout)[0].files.map((f) => f.path); } catch { /* reported below */ }
chk('npm pack --dry-run lists the files', Array.isArray(files), String(packed.stderr || packed.error || '').slice(0, 200));
if (files) {
  const need = ['package.json', 'README.md', 'LICENSE', 'NOTICE', ...ENTRIES.flatMap((e) => [pkg.exports[e].types, pkg.exports[e].default]).map((f) => f.replace(/^\.\//, ''))];
  const absent = need.filter((f) => !files.includes(f));
  chk(`it carries the README, LICENSE, NOTICE and both files of all ${ENTRIES.length} entry points`, absent.length === 0, absent.join(', '));
  const stray = files.filter((f) => !/^(?:dist\/|package\.json$|README\.md$|LICENSE$|NOTICE$)/.test(f));
  chk('and nothing outside dist besides those', stray.length === 0, stray.join(', '));
  const same = (f) => existsSync(join(CORE, f)) && readFileSync(join(CORE, f), 'utf8') === readFileSync(join(root, f), 'utf8');
  chk("its LICENSE and NOTICE are the repository's, byte for byte", same('LICENSE') && same('NOTICE'));
  // Link targets of the README outside code — inline links and images, reference definitions, href and src attributes.
  // Absolute URLs and in-page anchors always work; a relative path must be a packed file.
  const prose = readme.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
  const targets = [
    ...prose.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g),
    ...prose.matchAll(/^\s{0,3}\[[^\]]+\]:\s*<?([^\s>]+)>?/gm),
    ...prose.matchAll(/\b(?:href|src)\s*=\s*["']([^"']+)["']/g),
  ].map((m) => m[1]);
  const outside = targets.filter((t) => !/^(?:[a-z][a-z0-9+.-]*:|#)/i.test(t) && !files.includes(posix.normalize(t.split('#')[0])));
  chk(`every link of its README (${targets.length}) is an absolute URL, an in-page anchor or a file it carries`, targets.length > 0 && outside.length === 0, outside.join(', '));
}

// ── [10] the host documents name the core as it is built ──────────────────────
console.log('\n[10] the documents a host author follows name entry points and members that exist');
// The members a document may name are the declared members of that one interface, read from the root entry's exports with
// the checker (inherited members included): `Deps.list` fails even when another declaration happens to have a `list`.
const membersOf = (name) => {
  const x = surface['.'].get(name);
  if (!x) return null;
  return new Set(checker.getDeclaredTypeOfSymbol(x.symbol).getProperties().map((p) => p.getName()));
};
const OWNER = { Deps: 'Deps', deps: 'Deps', ctx: 'Ctx', RunAgentOptions: 'RunAgentOptions', RunCopilotOptions: 'RunCopilotOptions' };
const members = Object.fromEntries([...new Set(Object.values(OWNER))].map((n) => [n, membersOf(n)]));
for (const [n, m] of Object.entries(members)) chk(`${n} is exported from the root entry and has members`, !!m && m.size > 0, n);
const entrySpecs = new Set(ENTRIES.map(specifier));
for (const doc of ['README.md', 'README.ko.md', 'docs/OVERVIEW.md', 'docs/ko/OVERVIEW.md', 'docs/HOST_CONTRACT.md', 'docs/LIMITS.md', 'docs/WRITING_A_HOST.md', 'docs/DESIGN.md', 'docs/MODELS.md']) {
  const spans = [...readFileSync(join(root, doc), 'utf8').matchAll(/`([^`\n]+)`/g)].map((m) => m[1]);
  const badEntry = new Set(), badMember = new Set();
  for (const span of spans) {
    // The package name followed by a character that cannot continue it: the core's specifiers, not the other packages' names.
    for (const m of span.matchAll(/@cosmo-loop\/action-gate(?![\w-])(?:\/[\w-]+)?/g)) if (!entrySpecs.has(m[0])) badEntry.add(m[0]);
    for (const m of span.matchAll(/\b(Deps|deps|ctx|RunAgentOptions|RunCopilotOptions)\.([A-Za-z_$][\w$]*)/g)) if (!members[OWNER[m[1]]]?.has(m[2])) badMember.add(m[0]);
  }
  chk(`${doc}: every core specifier it names is an entry point`, badEntry.size === 0, [...badEntry].join(', '));
  chk(`${doc}: every Deps / ctx / options member it names is a member of that interface`, badMember.size === 0, [...badMember].join(', '));
}

console.log(`\n${pass}/${tot} PASS`);
process.exit(pass === tot ? 0 : 1);
