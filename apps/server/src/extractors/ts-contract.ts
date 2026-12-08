/**
 * ts-contract extractor (deterministic, no LLM, TypeScript compiler API — syntax only, no type checker)
 *  One TS/TSX file → one node per exported symbol (component / hook / function / type)
 *  · component: props contract (name, type, optional, default, comment) — React.FC<P> / parameter type P / destructuring defaults
 *  · hook / function: signature (parameters, return type) + JSDoc
 *  · type: member table of interfaces/type aliases
 *  · common: declaration excerpt (fenced, capped) — for "what does this component actually do", the code itself is the primary evidence.
 *          (Behavior such as "ExcelImportPopup prepends a header row" is only searchable when the source text is present)
 *  · a registry file (typedRegistry.ts) yields one `r.<name> → symbol` mapping node + 'exposes' links
 *  · links: symbol → module 'defined-in' (ts-module creates the module node in the same run → resolved in batch)
 *  id = <ns>/symbol/<module>#<Name> (kind-independent — the registry can link without knowing the kind)
 *  Every body carries source text, so each part is redacted by its own rule before it is written: code (the declaration, the
 *  signature, types) by redact(), comments (JSDoc, member comments) by redactProse(), and a default value by its name — a prop
 *  whose name marks a secret (`apiKey = '…'`) shows no default at all. A key written into `export const API_KEY: string = '…'`
 *  must not reach the KB, its readers or the model provider.
 */
import ts from 'typescript';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Extractor, NodeDraft, SourceConnector, SourceUnit } from '@cosmo-loop/action-gate/ingest';
import { nodeId } from '@cosmo-loop/action-gate/ingest';
import type { FsConnector } from '../connectors/fs.js';
import { redact, redactProse, secretNamed } from './peers.js';

const EXCERPT_MAX = 12000;
interface Member { name: string; optional: boolean; type: string; comment: string }
interface TypeInfo { members: Member[]; extends: string[] }

const symbolId = (ns: string, key: string, name: string) => nodeId(ns, 'symbol', `${key}#${name}`);

export const tsContractExtractor: Extractor = {
  id: 'ts-contract', method: 'deterministic',
  accepts: (u) => u.kind === 'file' && /\.(ts|tsx)$/.test(u.key) && !/\.d\.ts$/.test(u.key),
  async extract(u: SourceUnit, c: SourceConnector): Promise<NodeDraft[]> {
    const fs = c as FsConnector;
    const src = u.content;
    const sf = ts.createSourceFile(u.key, src, ts.ScriptTarget.Latest, true, u.key.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const moduleId = nodeId(fs.ns, 'module', u.key);
    const isTsx = u.key.endsWith('.tsx');
    const out: NodeDraft[] = [];

    // ── 1) type catalog (exported or not — for props resolution)
    const types = new Map<string, TypeInfo>();
    for (const st of sf.statements) {
      if (ts.isInterfaceDeclaration(st)) {
        types.set(st.name.text, { members: membersOf(st.members, sf, src), extends: (st.heritageClauses || []).flatMap((h) => h.types.map((t) => t.expression.getText(sf))) });
      } else if (ts.isTypeAliasDeclaration(st)) {
        const info: TypeInfo = { members: [], extends: [] };
        collectTypeNode(st.type, info, sf, src);
        types.set(st.name.text, info);
      }
    }
    const resolveType = (name: string, seen = new Set<string>()): Member[] => {
      if (seen.has(name)) return []; seen.add(name);
      const t = types.get(name); if (!t) return [];
      return [...t.extends.flatMap((e) => resolveType(e.replace(/<.*$/, ''), seen)), ...t.members];
    };

    // ── 2) exported symbols
    const jsdocOf = (n: ts.Node) => {
      const ranges = ts.getLeadingCommentRanges(src, n.getFullStart()) || [];
      const last = ranges[ranges.length - 1];
      if (!last) return '';
      return redactProse(src.slice(last.pos, last.end).replace(/^\/\*+|\*+\/$/g, '').split('\n').map((l) => l.replace(/^\s*\*\s?/, '').replace(/^\/\/\s?/, '').trimEnd()).join('\n').trim());
    };
    const excerpt = (n: ts.Node) => { const t = blankedText(n, sf); return redact(t.length > EXCERPT_MAX ? t.slice(0, EXCERPT_MAX) + `\n… (${t.length - EXCERPT_MAX} chars truncated)` : t); };
    const member = (m: Member) => ({ ...m, type: redact(m.type), comment: redactProse(m.comment) });
    const defaultCell = (name: string, text: string) => (secretNamed(name) ? '[redacted]' : redact(text));

    const emitSymbol = (name: string, decl: ts.Node, fn: ts.SignatureDeclaration | null, typeAnn: ts.TypeNode | undefined, exportedDefault: boolean) => {
      const kind = /^use[A-Z]/.test(name) ? 'hook' : /^[A-Z]/.test(name) && (isTsx || (typeAnn && /\bFC\b|FunctionComponent/.test(typeAnn.getText(sf)))) ? 'component' : 'function';
      const doc = jsdocOf(decl);
      // props: React.FC<P> | (props: P) | ({..}: P)
      let propsName: string | null = null; const defaults = new Map<string, string>();
      if (typeAnn && ts.isTypeReferenceNode(typeAnn) && typeAnn.typeArguments?.[0] && ts.isTypeReferenceNode(typeAnn.typeArguments[0])) propsName = typeAnn.typeArguments[0].typeName.getText(sf);
      const p0 = fn?.parameters?.[0];
      if (p0) {
        if (!propsName && p0.type && ts.isTypeReferenceNode(p0.type)) propsName = p0.type.typeName.getText(sf);
        if (ts.isObjectBindingPattern(p0.name)) for (const el of p0.name.elements) if (el.initializer && ts.isIdentifier(el.name)) defaults.set(el.name.text, el.initializer.getText(sf));
        if (!propsName && p0.type && ts.isTypeLiteralNode(p0.type)) { const info: TypeInfo = { members: [], extends: [] }; collectTypeNode(p0.type, info, sf, src); types.set(`${name}$inline`, info); propsName = `${name}$inline`; }
      }
      const props = propsName ? resolveType(propsName) : [];
      const params = redact(fn ? fn.parameters.map((p) => blankedText(p, sf).replace(/\s+/g, ' ')).join(', ') : '');
      const ret = redact(fn?.type ? fn.type.getText(sf) : (typeAnn ? typeAnn.getText(sf) : ''));
      const lines: string[] = [];
      if (doc) lines.push(doc, '');
      lines.push(`- kind: ${kind}`, `- module: [[${moduleId}]]`, `- path: \`${u.key}\``, `- export: ${exportedDefault ? 'default' : 'named'}`);
      if (params || ret) lines.push(`- signature: \`(${params})${ret ? ` → ${ret}` : ''}\``);
      if (props.length) {
        lines.push('', `## Props${propsName && !propsName.endsWith('$inline') ? ` (${propsName})` : ''}`, '| prop | type | required | default | description |', '|---|---|---|---|---|');
        for (const m of props.map(member)) lines.push(`| ${m.name} | \`${cell(m.type)}\` | ${m.optional ? '' : '●'} | ${defaults.has(m.name) ? `\`${cell(defaultCell(m.name, defaults.get(m.name)!))}\`` : ''} | ${cell(m.comment)} |`);
      }
      lines.push('', '## Source', '```' + (isTsx ? 'tsx' : 'ts'), excerpt(decl), '```');
      out.push({ id: symbolId(fs.ns, u.key, name), type: kind, title: kind === 'component' ? `<${name}>` : name, body: lines.join('\n'), grade: 'DICTIONARY', tier: c.tier,
        links: [{ to: moduleId, rel: 'defined-in' }], meta: { kind, module: u.key, props: props.length, default: exportedDefault } });
    };

    const ex = collectExports(sf);
    for (const [name, d] of ex.symbols) emitSymbol(name, d.decl, d.fn, d.typeAnn, name === ex.defaultName);

    // exported interfaces/type aliases → type nodes
    for (const st of sf.statements) {
      if ((ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st)) && hasModifier(st, ts.SyntaxKind.ExportKeyword)) {
        const name = st.name.text; const members = resolveType(name);
        const lines = [jsdocOf(st), `- kind: type`, `- module: [[${moduleId}]]`, `- path: \`${u.key}\``];
        if (members.length) { lines.push('', '| member | type | optional | description |', '|---|---|---|---|'); for (const m of members.map(member)) lines.push(`| ${m.name} | \`${cell(m.type)}\` | ${m.optional ? '?' : ''} | ${cell(m.comment)} |`); }
        else lines.push('', '```ts', excerpt(st), '```');
        out.push({ id: symbolId(fs.ns, u.key, name), type: 'type', title: name, body: lines.filter((l, i) => !(i === 0 && !l)).join('\n'), grade: 'DICTIONARY', tier: c.tier, links: [{ to: moduleId, rel: 'defined-in' }], meta: { kind: 'type', module: u.key, members: members.length } });
      }
    }

    // ── 3) r registry → mapping node
    if (/typedRegistry\.ts$/.test(u.key)) {
      // localName → { key, symbol }: `import { SelectBox as Select }` links by the original name (SelectBox),
      // `import X from` / `{ default as X }` link by the target file's export default declaration name.
      const imports = new Map<string, { key: string; symbol: string | null }>();
      for (const st of sf.statements) if (ts.isImportDeclaration(st) && st.importClause && ts.isStringLiteral(st.moduleSpecifier)) {
        const spec = st.moduleSpecifier.text; const key = resolveModuleKey(spec, fs); if (!key) continue;
        const tgt = exportsOf(key, fs);
        if (st.importClause.name) imports.set(st.importClause.name.text, { key, symbol: tgt.defaultName });
        const nb = st.importClause.namedBindings;
        if (nb && ts.isNamedImports(nb)) for (const e of nb.elements) {
          const orig = (e.propertyName || e.name).text;
          const sym = orig === 'default' ? tgt.defaultName : tgt.symbols.has(orig) ? orig : null;
          imports.set(e.name.text, { key, symbol: sym });
        }
      }
      const entries: { name: string; key?: string; symbol?: string | null }[] = [];
      for (const st of sf.statements) if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || d.name.text !== 'r' || !d.initializer) continue;
        const obj = unwrap(d.initializer); if (!ts.isObjectLiteralExpression(obj)) continue;
        for (const p of obj.properties) {
          const local = ts.isShorthandPropertyAssignment(p) ? p.name.text : ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && ts.isIdentifier(p.initializer) ? p.initializer.text : null;
          const name = ts.isShorthandPropertyAssignment(p) ? p.name.text : ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) ? p.name.text : null;
          if (!name) continue;
          const im = local ? imports.get(local) : undefined;
          entries.push({ name, key: im?.key, symbol: im?.symbol });
        }
      }
      if (entries.length) {
        const links = entries.filter((e) => e.key && e.symbol).map((e) => ({ to: symbolId(fs.ns, e.key!, e.symbol!), rel: 'exposes' }));
        const body = [`Registry exposed to screens as the host's \`r\` import. Screens use only this surface (no direct imports of core-internal paths).`, `- path: \`${u.key}\``, `- entries: ${entries.length}`, '',
          '| r.* | defining module |', '|---|---|', ...entries.map((e) => `| r.${e.name} | ${e.key ? `\`${e.key}\`${e.symbol && e.symbol !== e.name ? ` (${e.symbol})` : ''}` : '(external / unresolved)'} |`)].join('\n');
        out.push({ id: nodeId(fs.ns, 'registry', 'r'), type: 'registry', title: 'r registry', body, grade: 'DICTIONARY', tier: c.tier, links: [{ to: moduleId, rel: 'defined-in' }, ...links], meta: { entries: entries.length } });
      }
    }
    return out;
  },
};

/*
 * Source text with the initialiser of every secret-named declaration blanked, read from the syntax tree rather than the text, so a
 * value is found however it is written: escaped quotes, a template literal over several lines, a concatenation over several lines,
 * a Map or array literal. Every string and template literal inside such an initialiser becomes `'[redacted]'`. A name the
 * extractor cannot read — a computed key (`['api' + 'Key']: '…'`, `obj[k] = '…'`) — is treated as secret: what is not
 * recognised loses its value rather than keeps it. redact() still runs on the result for what the tree does not name (comments,
 * credential shapes).
 */
const nameText = (n: ts.Node | undefined): string | null =>
  !n ? null : ts.isIdentifier(n) || ts.isPrivateIdentifier(n) || ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isNumericLiteral(n) ? n.text
    : ts.isPropertyAccessExpression(n) ? n.name.text : null;   // ElementAccess, ComputedPropertyName and the rest: not readable
/** The initialiser whose literals go, or undefined when this node names no secret */
function secretInitializer(n: ts.Node): ts.Node | undefined {
  const judge = (name: ts.Node | undefined, init: ts.Node | undefined) => {
    if (!init) return undefined;
    const t = nameText(name);
    return t === null || secretNamed(t) ? init : undefined;
  };
  // a destructuring pattern is not a name: its elements are judged one by one below
  if (ts.isVariableDeclaration(n) || ts.isParameter(n)) return ts.isIdentifier(n.name) ? judge(n.name, n.initializer) : undefined;
  if (ts.isPropertyDeclaration(n) || ts.isEnumMember(n) || ts.isPropertyAssignment(n)) return judge(n.name, n.initializer);
  if (ts.isShorthandPropertyAssignment(n)) return judge(n.name, n.objectAssignmentInitializer);
  if (ts.isBindingElement(n)) {
    if (!n.initializer) return undefined;
    // `{ token: tk = '…' }` is judged by both names; a computed property name is not readable
    const names = [n.propertyName, ts.isIdentifier(n.name) ? n.name : undefined].filter((x): x is ts.PropertyName => !!x);
    return names.some((x) => { const t = nameText(x); return t === null || secretNamed(t); }) ? n.initializer : undefined;
  }
  if (ts.isJsxAttribute(n)) return judge(n.name, n.initializer);
  if (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment) return judge(n.left, n.right);
  return undefined;
}
/** Nodes blankedText has visited, read by the test that pins its cost without a clock */
export const blankWork = { visits: 0 };
/**
 * One walk over the tree with an explicit stack, so a deep expression (`token = token = … = '…'`) neither re-reads a subtree nor
 * runs out of call stack: every node is visited once. Inside a secret initialiser every literal is blanked and nothing more is
 * judged — a nested secret initialiser there is already covered.
 */
export function blankedText(node: ts.Node, sf: ts.SourceFile): string {
  const start = node.getStart(sf); const text = node.getText(sf);
  const ranges: [number, number, string][] = [];
  const stack: [ts.Node, boolean][] = [[node, false]];
  while (stack.length) {
    const [n, blanking] = stack.pop()!;
    blankWork.visits++;
    if (blanking && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n))) {
      const s = n.getStart(sf) - start;
      const q = ts.isStringLiteral(n) ? text[s] : '`';
      ranges.push([s, n.end - start, `${q}[redacted]${q}`]);
      continue;
    }
    const init = blanking ? undefined : secretInitializer(n);
    ts.forEachChild(n, (c) => { stack.push([c, blanking || c === init]); });
  }
  if (!ranges.length) return text;
  ranges.sort((a, b) => a[0] - b[0]);
  let out = ''; let pos = 0;
  for (const [s, e, to] of ranges) { if (s < pos) continue; out += text.slice(pos, s) + to; pos = e; }
  return out + text.slice(pos);
}

function unwrap(e: ts.Expression): ts.Expression { let x = e; while (ts.isParenthesizedExpression(x) || ts.isAsExpression(x) || ts.isSatisfiesExpression(x) || ts.isTypeAssertionExpression(x)) x = x.expression; return x; }
const cell = (s: string) => String(s || '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ').slice(0, 220);

function membersOf(members: ts.NodeArray<ts.TypeElement>, sf: ts.SourceFile, src: string): Member[] {
  const out: Member[] = [];
  for (const m of members) {
    if (!ts.isPropertySignature(m) && !ts.isMethodSignature(m)) continue;
    const name = m.name.getText(sf);
    const type = ts.isMethodSignature(m) ? `(${m.parameters.map((p) => p.getText(sf)).join(', ')}) => ${m.type?.getText(sf) || 'void'}` : (m.type?.getText(sf) || 'any');
    const lead = (ts.getLeadingCommentRanges(src, m.getFullStart()) || []).map((r) => src.slice(r.pos, r.end)).join(' ');
    const trail = (ts.getTrailingCommentRanges(src, m.end) || []).map((r) => src.slice(r.pos, r.end)).join(' ');
    const comment = `${lead} ${trail}`.replace(/\/\*+|\*+\/|^\s*\*|\/\/+/g, ' ').replace(/\s+/g, ' ').trim();
    out.push({ name, optional: !!m.questionToken, type: type.replace(/\s+/g, ' '), comment });
  }
  return out;
}
function collectTypeNode(t: ts.TypeNode, info: TypeInfo, sf: ts.SourceFile, src: string) {
  if (ts.isTypeLiteralNode(t)) info.members.push(...membersOf(t.members, sf, src));
  else if (ts.isIntersectionTypeNode(t)) for (const p of t.types) collectTypeNode(p, info, sf, src);
  else if (ts.isTypeReferenceNode(t)) info.extends.push(t.typeName.getText(sf));
  else if (ts.isParenthesizedTypeNode(t)) collectTypeNode(t.type, info, sf, src);
}
interface ExportInfo { symbols: Map<string, { decl: ts.Node; fn: ts.SignatureDeclaration | null; typeAnn?: ts.TypeNode }>; defaultName: string | null }
const hasModifier = (st: ts.Node, k: ts.SyntaxKind) => ts.canHaveModifiers(st) && (ts.getModifiers(st) || []).some((m) => m.kind === k);
/** Collect only exported symbols that become nodes — those declared in this file. `export { X }` re-exports and import pass-throughs are excluded (no dangling links).
 *  default: `export default X` / `export default function X` / `export default React.memo(X)|forwardRef(X)` → X */
function collectExports(sf: ts.SourceFile): ExportInfo {
  const declared = new Map<string, { decl: ts.Node; fn: ts.SignatureDeclaration | null; typeAnn?: ts.TypeNode }>();
  const names = new Set<string>(); let defaultName: string | null = null;
  const innerName = (e: ts.Expression): string | null => {
    const x = unwrap(e);
    if (ts.isIdentifier(x)) return x.text;
    if (ts.isCallExpression(x) && x.arguments[0]) return innerName(x.arguments[0]);
    return null;
  };
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name) { declared.set(st.name.text, { decl: st, fn: st }); if (hasModifier(st, ts.SyntaxKind.ExportKeyword)) { names.add(st.name.text); if (hasModifier(st, ts.SyntaxKind.DefaultKeyword)) defaultName = st.name.text; } }
    else if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) {
      if (!ts.isIdentifier(d.name)) continue;
      const init = d.initializer ? unwrap(d.initializer) : undefined;
      const fn = init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) ? init : null;
      declared.set(d.name.text, { decl: st, fn, typeAnn: d.type });
      if (hasModifier(st, ts.SyntaxKind.ExportKeyword)) names.add(d.name.text);
    }
    else if (ts.isExportAssignment(st) && !st.isExportEquals) defaultName = innerName(st.expression);
    else if (ts.isExportDeclaration(st) && st.exportClause && ts.isNamedExports(st.exportClause) && !st.moduleSpecifier) for (const e of st.exportClause.elements) names.add((e.propertyName || e.name).text);
  }
  if (defaultName) names.add(defaultName);
  const symbols: ExportInfo['symbols'] = new Map();
  for (const n of names) { const d = declared.get(n); if (d) symbols.set(n, d); }
  if (defaultName && !symbols.has(defaultName)) defaultName = null;
  return { symbols, defaultName };
}
const exportsCache = new Map<string, ExportInfo>();
/** Exported symbols of another file (for registry link resolution). Parsed once per file. */
function exportsOf(key: string, fs: FsConnector): ExportInfo {
  let mtime = 0; try { mtime = statSync(join(fs.root, key)).mtimeMs; } catch { /* 0 if missing */ }
  const ck = `${fs.root}::${key}::${mtime}`; // cache miss when the file changes
  let v = exportsCache.get(ck);
  if (!v) {
    try { const src = readFileSync(join(fs.root, key), 'utf8'); v = collectExports(ts.createSourceFile(key, src, ts.ScriptTarget.Latest, true, key.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)); }
    catch { v = { symbols: new Map(), defaultName: null }; }
    exportsCache.set(ck, v);
  }
  return v;
}
/** Root-relative import like 'packages/core/components/common/Template' → module key relative to the source root */
function resolveModuleKey(spec: string, fs: FsConnector): string | null {
  const rel = spec.replace(/^packages\/core\//, '').replace(/^@\//, '');
  // only a file in the source's view (FsConnector.contains: no link, not excluded) is opened for its exports
  for (const cand of [`${rel}.ts`, `${rel}.tsx`, `${rel}/index.ts`, `${rel}/index.tsx`]) if (fs.contains(cand)) return cand;
  return null;
}
