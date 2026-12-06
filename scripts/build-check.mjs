/**
 * build-check — static check that @cosmo-loop/action-gate builds standalone from its own src.
 *
 *  Without running tsc, this checks that the core can emit a self-contained dist: when it passes,
 *  `npm run build` yields a clean independent dist and examples/hospital/authoring-live runs on that dist alone.
 *
 *  Checks (invariants):
 *   1. Every import/require in core/src is one of —
 *        · a relative path inside core/src (resolves to a real file, never escapes src)
 *        · a declared dependency (package.json dependencies or peerDependencies)
 *        · a node built-in
 *      → anything reaching another workspace, host code or an undeclared package is FAIL.
 *   2. package.json: main=dist/index.js · types=dist/index.d.ts · files ⊇ dist · a build script exists.
 *   3. tsconfig: rootDir=src · outDir=dist · declaration=true (the dist output contract).
 *
 *  Imports are read with the TypeScript parser (static import/export, `import x = require()`, `require()`, `import()` and
 *  `import('x')` types), so a word like 'importer' in a comment is never taken for an import, and a computed specifier
 *  (`import(name)`, `require(path)`) is a violation because it cannot be checked.
 *
 *  Usage: node scripts/build-check.mjs [--package <dir>]   (default packages/core; the option exists for the rule tests)
 *  Output 'N/N PASS' + exit 0/1 (same contract as every other suite; test-all and the CI gate parse it).
 */
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve, relative, sep } from 'node:path';
import { builtinModules } from 'node:module';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
const pkgArg = process.argv.indexOf('--package');
const CORE = pkgArg >= 0 ? resolve(process.argv[pkgArg + 1]) : join(here, '..', 'packages', 'core');
const SRC = join(CORE, 'src');

const BUILTINS = new Set([
  ...builtinModules,
  ...builtinModules.map((m) => `node:${m}`),
]);

let pass = 0, fail = 0;
const checks = [];
function chk(name, ok, detail) {
  if (ok) { pass += 1; checks.push(`  ✅ ${name}`); }
  else { fail += 1; checks.push(`  ❌ ${name}${detail ? ` — ${detail}` : ''}`); }
}

// ── collect src files ───────────────────────────────────────────────────────
function walk(dir) {
  const out = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (e.endsWith('.ts')) out.push(p);
  }
  return out;
}
const files = existsSync(SRC) ? walk(SRC) : [];
chk('core/src has files', files.length > 0, `${files.length} files`);

// ── declared deps from package.json ────────────────────────────────────────
const pkg = JSON.parse(readFileSync(join(CORE, 'package.json'), 'utf8'));
const declaredDeps = new Set([...Object.keys(pkg.dependencies || {}), ...Object.keys(pkg.peerDependencies || {})]);

// ── extract import/require specifiers (TypeScript AST) ─────────────────────
/** Every module specifier in one source file; `null` stands for a specifier that is not a string literal. */
function moduleSpecifiers(text, fileName = 'x.ts') {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const specs = [];
  const lit = (n) => (n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) ? n.text : null);
  const visit = (n) => {
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier) specs.push(lit(n.moduleSpecifier));
    else if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference)) specs.push(lit(n.moduleReference.expression));
    else if (ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === 'require'))) specs.push(lit(n.arguments[0]));
    else if (ts.isImportTypeNode(n) && ts.isLiteralTypeNode(n.argument)) specs.push(lit(n.argument.literal));
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return specs;
}

let escapes = 0, dangling = 0, undeclared = 0, computed = 0, scanned = 0;
let usesNode = false; // node globals/built-ins used → @types/node required
const NODE_GLOBAL_RE = /\bprocess\.|\brequire\s*\(|\b__dirname\b|\b__filename\b|\bBuffer\b/;
const violations = [];

for (const file of files) {
  const src = readFileSync(file, 'utf8');
  if (NODE_GLOBAL_RE.test(src)) usesNode = true;
  for (const spec of moduleSpecifiers(src, file)) {
    scanned += 1;
    if (spec === null) { computed += 1; violations.push(`${relFile(file)}: computed import/require specifier (cannot be checked)`); continue; }

    if (spec.startsWith('.')) {
      // relative — must resolve to a real file and must not escape src
      const base = resolve(dirname(file), spec);
      const cand = [base, `${base}.ts`, join(base, 'index.ts'), base.replace(/\.js$/, '.ts')];
      const hit = cand.find((c) => existsSync(c) && statSync(c).isFile());
      const rel = relative(SRC, base);
      const escaped = rel.startsWith('..') || rel.split(sep)[0] === '..';
      if (escaped) { escapes += 1; violations.push(`${relFile(file)}: relative import escapes src → ${spec}`); }
      else if (!hit) { dangling += 1; violations.push(`${relFile(file)}: unresolved relative import → ${spec}`); }
    } else {
      // bare — declared dependency (dependencies or peerDependencies) or node built-in only
      //  (scoped packages compared by their first two segments)
      const head = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
      if (BUILTINS.has(head) || BUILTINS.has(spec)) { usesNode = true; continue; }
      if (declaredDeps.has(head)) continue;
      undeclared += 1;
      violations.push(`${relFile(file)}: undeclared/external package import → ${spec}`);
    }
  }
}
function relFile(f) { return relative(CORE, f); }

chk('no relative import escapes src (no coupling to other packages)', escapes === 0, `${escapes} found`);
chk('every relative import resolves to a real file (dangling 0)', dangling === 0, `${dangling} found`);
chk('bare imports are declared dependencies or node built-ins only', undeclared === 0, `${undeclared} found`);
chk('every import/require specifier is a string literal', computed === 0, `${computed} found`);

// ── package.json output contract ───────────────────────────────────────────
chk('package.json main=dist/index.js', pkg.main === 'dist/index.js', pkg.main);
chk('package.json types=dist/index.d.ts', pkg.types === 'dist/index.d.ts', pkg.types);
chk('package.json files ⊇ dist', Array.isArray(pkg.files) && pkg.files.includes('dist'), JSON.stringify(pkg.files));
chk('package.json has a build script', !!pkg.scripts?.build, pkg.scripts?.build);

// ── tsconfig output contract ───────────────────────────────────────────────
const tsc = JSON.parse(readFileSync(join(CORE, 'tsconfig.json'), 'utf8'));
const co = tsc.compilerOptions || {};
chk('tsconfig rootDir=src', co.rootDir === 'src', co.rootDir);
chk('tsconfig outDir=dist', co.outDir === 'dist', co.outDir);
chk('tsconfig declaration=true (emits d.ts)', co.declaration === true, String(co.declaration));

// ── node typings contract (@types/node is required when process/require/built-ins are used) ───
const devDeps = new Set(Object.keys(pkg.devDependencies || {}));
if (usesNode) {
  chk('@types/node declared as devDep (node globals/built-ins used)', devDeps.has('@types/node'), 'not declared');
  chk('tsconfig types includes node', Array.isArray(co.types) && co.types.includes('node'), JSON.stringify(co.types));
}

// ── output ─────────────────────────────────────────────────────────────────
console.log('== build-check — @cosmo-loop/action-gate standalone buildability (static) ==\n');
for (const line of checks) console.log(line);
if (violations.length) {
  console.log('\n  violations:');
  for (const v of violations.slice(0, 20)) console.log(`    · ${v}`);
}
const tot = pass + fail;
console.log(`\n${pass}/${tot} PASS — scanned ${scanned} imports in core/src · declared deps ${[...declaredDeps].join(',') || '-'} · static check, no build run`);
process.exit(fail === 0 ? 0 : 1);
