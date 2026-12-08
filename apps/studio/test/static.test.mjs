/**
 * Static checks on what the Studio ships: one product name, an English document, no third-party requests
 * at runtime, and onboarding steps that work from a fresh clone. No browser, server or build needed.
 *   node apps/studio/test/static.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const studio = fileURLToPath(new URL('..', import.meta.url));
const mcp = fileURLToPath(new URL('../../mcp-kb', import.meta.url));
const read = (p) => readFileSync(p, 'utf8');
// Built from escapes so this file does not match its own checks.
const NON_ENGLISH = new RegExp('[\\u3131-\\u318E\\uAC00-\\uD7A3\\u3400-\\u4DBF\\u4E00-\\u9FFF]', 'u');
const OTHER_NAME = new RegExp(['Cosmo', 'Studio'].join('\\s+'), 'i');

/** Every text file the two apps ship from source (no dependencies, no build output, no binary assets). */
function sourceFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p));
    else if (/\.(tsx?|mjs|js|json|css|html|md|svg)$/.test(name)) out.push(p);
  }
  return out;
}

test('index.html declares English and the product name used everywhere else', () => {
  const html = read(join(studio, 'index.html'));
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<title>ActionGate Studio<\/title>/);
});

test('the Studio requests nothing from third-party hosts at runtime', () => {
  const files = [join(studio, 'index.html'), ...sourceFiles(join(studio, 'src'))];
  for (const f of files) {
    const s = read(f);
    assert.doesNotMatch(s, /fonts\.googleapis\.com|fonts\.gstatic\.com/, f);
    assert.doesNotMatch(s, /<link[^>]+href="https?:\/\//, f);
    assert.doesNotMatch(s, /<script[^>]+src="https?:\/\//, f);
    assert.doesNotMatch(s, /@import\s+(url\()?['"]?https?:/, f);
    // a stylesheet loads only what the application ships: no font, image or sheet from another host
    if (f.endsWith('.css')) assert.doesNotMatch(s, /url\(\s*['"]?(https?:)?\/\//, f);
  }
});

test('the typefaces are bundled with the application, not fetched', () => {
  // Geist and Geist Mono come from two packages that carry the font files; Vite bundles them because main.tsx imports them
  const pkg = JSON.parse(read(join(studio, 'package.json')));
  const main = read(join(studio, 'src', 'main.tsx'));
  const tokens = read(join(studio, 'src', 'styles', 'tokens.css'));
  const require = createRequire(join(studio, 'package.json'));
  for (const [name, family] of [['@fontsource-variable/geist', 'Geist Variable'], ['@fontsource-variable/geist-mono', 'Geist Mono Variable']]) {
    assert.ok(pkg.dependencies?.[name], `${name} is not a dependency of the Studio`);
    assert.ok(main.includes(`import '${name}';`), `main.tsx does not import ${name}`);
    // the package's stylesheet is what the browser gets: every file it names is inside the package
    const sheet = require.resolve(name);
    const css = read(sheet);
    const urls = [...css.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1].trim().replace(/^['"]|['"]$/g, ''));
    assert.ok(urls.length > 0, `${name}: no font file declared`);
    for (const u of urls) {
      assert.match(u, /^\.\/files\/[\w.-]+\.woff2?$/, `${name}: ${u} is not a file of the package`);
      assert.ok(statSync(join(dirname(sheet), u)).size > 0, `${name}: ${u} is missing`);
    }
    // the tokens name the family the bundled files declare, first in the stack
    assert.ok(css.includes(`font-family: '${family}'`), `${name} does not declare ${family}`);
    assert.ok(tokens.includes(`"${family}",`), `tokens.css does not use ${family}`);
    assert.equal(JSON.parse(read(join(dirname(sheet), 'package.json'))).license, 'OFL-1.1', `${name}: licence changed, update apps/studio/README.md`);
  }
  assert.match(read(join(studio, 'README.md')), /SIL Open Font License/, 'the README names the licence of the bundled fonts');
});

test('the theme applied before the first paint and the theme control read the same key and the same query parameter', () => {
  const html = read(join(studio, 'index.html'));
  const theme = read(join(studio, 'src', 'lib', 'theme.ts'));
  const key = theme.match(/THEME_KEY = '([^']+)'/)?.[1];
  assert.ok(key, 'lib/theme.ts declares THEME_KEY');
  assert.ok(html.includes(`localStorage.getItem('${key}')`), 'index.html reads the stored theme under the same key');
  assert.ok(html.includes(".get('theme')") && theme.includes(".get('theme')"), 'both read ?theme=');
  // every storage access of the theme is inside a try: a blocked storage must not break the page
  for (const [where, s] of [['index.html', html], ['lib/theme.ts', theme]]) {
    const lines = s.split('\n').filter((l) => /localStorage\.\w+\(/.test(l));
    assert.ok(lines.length > 0, `${where} reads the stored theme`);
    for (const l of lines) assert.match(l, /try\s*\{[^}]*localStorage\./, `${where}: storage access outside a try — ${l.trim().slice(0, 80)}`);
  }
});

test('no second product name for the operator UI', () => {
  for (const f of [...sourceFiles(studio), ...sourceFiles(mcp)]) assert.doesNotMatch(read(f), OTHER_NAME, f);
});

test('shipped sources are English (no Hangul or Han characters)', () => {
  for (const f of [...sourceFiles(studio), ...sourceFiles(mcp)]) {
    const m = read(f).match(NON_ENGLISH);
    assert.equal(m, null, `${f}: '${m?.[0]}'`);
  }
});

test('the run instructions build the core and create the server config before starting the server', () => {
  for (const readme of [join(studio, 'README.md'), join(mcp, 'README.md')]) {
    const s = read(readme);
    const section = s.slice(s.indexOf('## Running from the repository root'));
    const delegates = section.includes('../server/README.md#running-from-the-repository-root');
    const inline = /npm run build\b[\s\S]*actiongate\.sources\.example\.json[\s\S]*npm run studio:server/.test(section);
    assert.ok(delegates || inline, `${readme}: starts the server without building the core or creating its config`);
  }
});

const src = (rel) => read(join(studio, 'src', rel));
const studioSources = () => [join(studio, 'index.html'), join(studio, 'vite.config.ts'), ...sourceFiles(join(studio, 'src'))].map(read).join('\n');

test('every shipped public asset is referenced (no dead brand files)', () => {
  const all = studioSources();
  const walk = (d, base = '') => readdirSync(d).flatMap((n) => statSync(join(d, n)).isDirectory() ? walk(join(d, n), `${base}${n}/`) : [`${base}${n}`]);
  for (const f of walk(join(studio, 'public'))) assert.ok(all.includes(`/${f}`), `public/${f} is never referenced`);
});

test('no partition names of a particular deployment are built into the UI', () => {
  const all = sourceFiles(join(studio, 'src')).map(read).join('\n');
  assert.doesNotMatch(all, /['"](cosmo|df|wms)['"]/, 'a hard-coded partition name');
  assert.doesNotMatch(all, /--color-p-/, 'per-partition colour tokens');
  assert.doesNotMatch(all, /PARTITION_COLOR\b/);
});

test('every colour utility used in the UI has a theme token (no class that silently generates nothing)', () => {
  // index.css maps every Tailwind colour name to a design token and clears the default palette, so a colour class is a token
  // or nothing. A token name may carry hyphens and digits (text-text-2, border-line-soft, bg-person-wash).
  const css = src('index.css');
  assert.match(css, /--color-\*:\s*initial/, 'the default Tailwind palette is cleared');
  const tokenSheet = src('styles/tokens.css');
  const tokens = new Set();
  for (const m of css.matchAll(/--color-([a-z0-9-]+)\s*:\s*var\(--([a-z0-9-]+)\)/g)) {
    assert.equal(m[1], m[2], `--color-${m[1]} maps to another token (--${m[2]})`);
    assert.ok(new RegExp(`--${m[2]}\\s*:`).test(tokenSheet), `--${m[2]} is not defined in tokens.css`);
    tokens.add(m[1]);
  }
  assert.ok(tokens.size >= 20, 'the colour mapping is in index.css');
  const builtin = new Set(['transparent', 'current', 'inherit']);
  // utilities with the same prefix that are not colours
  const notColour = /^(xs|sm|base|lg|xl|left|right|center|justify|start|end|wrap|nowrap|balance|pretty|ellipsis|clip|collapse|separate|none|solid|dashed|dotted|double|hidden|[trblxyse](-\d+)?|offset-\d+|buffer)$/;
  const all = sourceFiles(join(studio, 'src')).filter((f) => f.endsWith('.tsx')).map(read).join('\n');
  const colourClass = /(?<![\w-])(?:text|bg|border(?:-[trblxyse])?|outline|ring|fill|stroke|decoration|divide|accent|caret|placeholder)-([a-z][a-z0-9-]*)(?:\/\d+)?(?![\w-])/g;
  const colourNames = (text) => [...text.matchAll(colourClass)].filter((m) => !notColour.test(m[1]));
  // The screens are drawn with the stylesheets' own classes and use few utilities, so a count of what the scan finds says
  // nothing; the scan is proved on a sample instead: it reads hyphenated and numbered token names, an opacity suffix and a
  // side, and it leaves alone the utilities that share a prefix with a colour.
  assert.deepEqual(colourNames('text-text-2 bg-person-wash/50 border-b-line-soft text-sm border-dashed bg-nonesuch').map((m) => m[1]),
    ['text-2', 'person-wash', 'line-soft', 'nonesuch']);
  for (const m of colourNames(all)) assert.ok(tokens.has(m[1]) || builtin.has(m[1]), `${m[0]} has no --color-${m[1]} token`);
  // no colour outside the tokens: a literal colour in a component or a stylesheet other than tokens.css would not follow the theme
  for (const f of sourceFiles(join(studio, 'src'))) {
    if (f.endsWith(join('styles', 'tokens.css'))) continue;
    const text = read(f).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    assert.doesNotMatch(text, /#[0-9a-fA-F]{6}\b/, `${f}: a literal colour`);
    assert.doesNotMatch(text, /\brgba?\(\s*\d/, `${f}: a literal colour`);
  }
});

test('input hints match the key handling (Enter sends, Shift+Enter is a new line)', () => {
  for (const f of ['screens/Dev.tsx', 'screens/Agent.tsx']) {
    const s = src(f);
    if (!/ctrlKey|metaKey/.test(s)) assert.doesNotMatch(s, /Ctrl\+Enter/, f);
  }
});

test('promotion to VERIFIED, every destructive action and a forced re-extraction ask first', () => {
  // The two steps themselves are tested by really clicking them (test/ui-logic.test.mjs, the last block): DecisionView,
  // PurgeBar and AskStep draw one state, and only their Confirm button sends. What is checked here is the wiring of the
  // two screens: every such request is sent from exactly one place, that place is the handler of a Confirm button, and the
  // first button of each step does nothing but open it. A first button that sends directly fails one of the two.
  const nodes = src('screens/Nodes.tsx'), pipe = src('screens/Pipeline.tsx');
  const lines = (s, call) => s.split('\n').filter((l) => l.includes(call));
  const once = (s, call, where, why) => { const ls = lines(s, call); assert.equal(ls.length, 1, `${call}: sent from ${ls.length} places`); assert.ok(where.test(ls[0]), `${call}: ${why}`); };
  // Nodes: the decision card's second step, and the clean-up's
  once(nodes, ' verify.mutate(', /^\s*const sendPromote = /, 'not in sendPromote');
  once(nodes, 'unverify.mutate(', /^\s*const sendWithdraw = /, 'not in sendWithdraw');
  once(nodes, 'review.mutate(', /^\s*const sendReview = /, 'not in sendReview');
  once(nodes, 'purge.mutate(', /onConfirm=\{\(withOrphans\) => \{ if \(!purge\.isPending\) purge\.mutate\(withOrphans\); \}\}/, 'not the Confirm handler of the clean-up, with what its statement said');
  assert.ok(nodes.includes('onOpen={() => setPurging(true)} onCancel={() => setPurging(false)}'), 'the first button of the clean-up only opens its statement');
  for (const f of ['sendPromote', 'sendWithdraw', 'sendReview']) for (const l of lines(nodes, `${f}(`).concat(lines(nodes, `{${f}}`))) assert.match(l, /const send|onPromote=|onWithdraw=|onReject=|onUnreject=/, `${f} is called outside the decision card's handlers: ${l.trim().slice(0, 90)}`);
  // Pipeline: a forced run of one source, a forced batch, stopping a batch, inheriting verification
  once(pipe, 'start.mutate({ id, force: true })', /^\s*const confirmForce = /, 'a forced run is sent outside confirmForce');
  assert.equal(lines(pipe, 'force: true').length, 2, 'force: true is sent from two places, the two Confirm handlers');
  once(pipe, 'runAll.mutate({ domain, force: true })', /^\s*const confirmForceBatch = /, 'a forced batch is sent outside confirmForceBatch');
  once(pipe, 'cancelAll.mutate(', /^\s*const confirmStop = /, 'a batch is stopped outside confirmStop');
  once(pipe, 'run.mutate(', /<AskStep ask=\{step\}[^>]*onConfirm=\{\(\) => \{ if \(!run\.isPending\) run\.mutate\(items\); \}\}/, 'inheriting is sent outside the Confirm button of its step');
  for (const f of ['confirmForce(', 'confirmForceBatch(', 'confirmStop}']) for (const l of lines(pipe, f).filter((x) => !/^\s*const confirm/.test(x))) assert.match(l, /<AskStep [^>]*onConfirm=/, `${f} outside an AskStep's Confirm`);
  // the first buttons only open the step
  assert.ok(pipe.includes("onForce={() => open({ kind: 'force', id: s.id })}"), 'Force… on a row opens the statement');
  assert.ok(pipe.includes("onClick={() => open({ kind: 'stop' })}"), 'Stop… opens the statement');
  assert.ok(pipe.includes("const runBatch = (domain?: string) => (batchForce ? open({ kind: 'force-batch', domain }) : runAll.mutate({ domain, force: false }));"), 'a batch with force ticked opens the statement; without it nothing is forced');
  assert.match(pipe, /variant="review"[^>]*onClick=\{\(\) => setAsking\(true\)\}/, 'Promote the ticked… opens the statement');
  // no native dialog on the knowledge screens or in what they draw
  for (const f of ['screens/Nodes.tsx', 'screens/Query.tsx', 'screens/Graph.tsx', 'screens/Pipeline.tsx', 'components/pipeline/AskStep.tsx', 'components/pipeline/SourceRows.tsx', 'components/pipeline/EventLog.tsx', 'components/pipeline/RunHistory.tsx', 'components/graph/GraphDetail.tsx', 'components/graph/GraphLegend.tsx', 'app/Shell.tsx']) {
    assert.doesNotMatch(src(f).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''), /\b(?:window\.)?(?:confirm|prompt|alert)\(/, `${f}: a native dialog`);
  }
  // a tick keeps the candidate as listed at that moment, and the request is built from the ticks whose body was opened and is still the one listed
  assert.ok(pipe.includes('useState<Map<string, InheritCandidate>>') && pipe.includes('const items = inheritItems(ticked.values(), opened);'), 'only opened and ticked candidates are sent, with the fingerprint of the body shown');
  // the candidate list is not read while a person reads it: its query is disabled then, which stops the polling and keeps an
  // invalidation from fetching it (the behaviour itself is tested in ui-logic.test.mjs)
  assert.match(pipe, /queryKey: \['verified-candidates', source\][^\n]*enabled: !open/, 'the candidate list is not read again under the person while it is open');
  assert.doesNotMatch(pipe, /digest/, 'no candidate-set digest: each node is named with its own fingerprint');
});

test('every mutation is labelled so its failure notice says what failed', () => {
  for (const f of ['screens/Nodes.tsx', 'screens/Pipeline.tsx']) {
    const s = src(f);
    const n = (s.match(/useMutation\(\{/g) || []).length;
    const labelled = (s.match(/useMutation\(\{\s*meta: \{ label: '[^']+' \}/g) || []).length;
    assert.equal(labelled, n, `${f}: ${n - labelled} unlabelled mutation(s)`);
  }
});

test('third-party icon paths carry their licence notice', () => {
  const ui = src('components/ui.tsx');
  assert.match(ui, /Lucide/);
  assert.match(ui, /ISC License/);
  assert.match(ui, /Cole Bemis/);
});

// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// The Nodes, Query and Dev screens
// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
test('promotion, withdrawal, rejection, cleanup and closing a request are asked in the page, with their consequences, not in a native dialog', () => {
  // a native confirm() or prompt() cannot state what follows, cannot be styled as a person's decision, and blocks the page.
  // (The confirmation card of a turn still asks through the shared hook, lib/useAgentTurns.ts: that is the Agent screen's rule.)
  for (const f of ['screens/Nodes.tsx', 'screens/Dev.tsx', 'screens/Query.tsx', 'components/DecisionCard.tsx', 'components/NodeReader.tsx']) {
    const s = src(f).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    assert.doesNotMatch(s, /\b(?:window\.)?(?:confirm|prompt|alert)\(/, `${f}: a native dialog`);
  }
  const nodes = src('screens/Nodes.tsx');
  // what is sent is the copy the decision card showed, from the card's own Confirm button (lib/review.ts promoteRequest, withdrawRequest)
  assert.match(nodes, /onPromote=\{sendPromote\} onWithdraw=\{sendWithdraw\}/);
  const card = src('components/DecisionCard.tsx');
  assert.match(card, /variant="decide"[^>]*onClick=\{\(\) => onPromote\(snap\)\}>Confirm · \{PROMOTE_LABEL\}/, 'the orange fill is the button that sends the promotion');
  assert.equal((card.match(/variant="decide"/g) || []).length, 1, 'and no other button of the card is the orange fill');
  assert.equal((nodes.match(/variant="decide"/g) || []).length, 0);
  // closing a request asks for its reason first and sends only from its Confirm button
  assert.match(src('screens/Dev.tsx'), /disabled=\{!closing\.reason\.trim\(\)\} onClick=\{\(\) => void close\(\)\}>Confirm · Close request/);
});

test('the list of nodes is asked for in steps and drawn windowed: no request for every node at once by default', () => {
  const nodes = src('screens/Nodes.tsx');
  assert.match(nodes, /useState\(PAGE\)/, 'the list starts with one step');
  assert.match(nodes, /<VirtualList items=\{rows\}/);
  assert.doesNotMatch(nodes, /limit: '\d{3,}'/, 'no fixed large limit');
  assert.match(src('lib/review.ts'), /export const PAGE = \d{3}\b/);
  // the screens lay themselves out on a narrow viewport, and their stylesheet is one of the system's
  const reg = src('app/registry.ts');
  for (const id of ['nodes', 'query', 'dev']) assert.match(reg, new RegExp(`id: '${id}',[^}]*flow: true`), `${id} is not marked flow`);
  assert.match(src('index.css'), /@import "\.\/styles\/screens\.css" layer\(components\);/);
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// The Pipeline screen: its stylesheet keeps the system's rules, and the screen is wired the way its layout needs.
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════
/** Every rule of a stylesheet as [selector, declarations], comments removed, at-rule wrappers flattened. */
function rulesOf(css) {
  const out = [];
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) out.push([m[1].replace(/@[^{]+$/, '').trim(), m[2]]);
  return out;
}

test('pipeline.css: orange is only ever a person, red only a refusal or a failure, and the gate is the one solid block', () => {
  const css = src('styles/pipeline.css');
  const rules = rulesOf(css);
  assert.ok(rules.length > 120, 'the rules of the stylesheet were read');
  // what waits for a person: a waiting notice and its decision, the candidates read for it, an id conflict, a skipped candidate
  // (a step a person opened and has not yet confirmed is theirs too: .pl-ask)
  const PERSON = /\.pl-(wait|waits|read|cand|decide|skipped|ask|why-code\.is-conflict)|\.is-conflict|i\.is-hu/;
  // a refusal or a failure: a rejected draft, a failed unit or run, a lost stream, the reason beside them
  const REFUSAL = /\.pl-(no|why|status\.is-failed|st\.is-failed|why-code\.is-(refused|error))|\.is-reject|\.is-fail|\.is-lost|\.is-failed|i\.is-no/;
  for (const [sel, body] of rules) {
    if (/var\(--(person|gate-person)[\w-]*\)/.test(body)) assert.match(sel, PERSON, `orange outside a person's place: ${sel}`);
    if (/var\(--(refuse|gate-refuse)[\w-]*\)/.test(body)) assert.match(sel, REFUSAL, `red outside a refusal or a failure: ${sel}`);
    // the partition hues are given by the server's order through inline styles, never by this stylesheet
    assert.doesNotMatch(body, /var\(--p-\d\)/, `a partition hue fixed in the stylesheet: ${sel}`);
    assert.doesNotMatch(body, /gradient\(|text-shadow|filter\s*:|backdrop-filter/, `a gradient, a glow or a filter: ${sel}`);
    // a box-shadow is only ever a line drawn inside an element: a hairline ring, or the 2 px bar of a chosen row (no offset shadow, no blur)
    for (const sh of body.matchAll(/box-shadow\s*:\s*([^;]+)/g)) assert.match(sh[1].trim(), /^(none|inset (0 0 0 [\d.]+px|2px 0 0) var\(--[\w-]+\))$/, `a shadow that is not an inner line: ${sel}`);
  }
  // the solid block: only the gate cell is filled with the gate, and its title block with the gate's title colour
  const filled = rules.filter(([, body]) => /background\s*:\s*var\(--(gate|gate-head|ink)\)/.test(body)).map(([sel]) => sel);
  assert.ok(filled.length >= 2 && filled.every((sel) => /\.pl-gate/.test(sel)), `a second solid block: ${filled.join(' | ')}`);
  // motion belongs to an arriving event, and only where the reader has not asked for stillness
  const motion = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const outside = motion.replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}/g, '');
  assert.doesNotMatch(outside, /animation\s*:/, 'an animation outside the reduced-motion guard');
  assert.doesNotMatch(motion, /transition\s*:/, 'the screen adds no transition of its own');
  assert.match(motion, /@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*\.pl-ev\.is-enter[\s\S]*\.pl-dot\.is-tick/);
  // no type below the 11 px floor, and sizes come from the scale
  assert.doesNotMatch(motion, /font(-size)?\s*:[^;]*\b(\d|10)px/, 'type below 11 px');
});

test('pipeline.css: every class is the screen\'s own (pl-) or a state of one (is-), so no other stylesheet can reach into it', () => {
  // a bare word as a state class (.note, .node, .on) is one rule away from colliding with a component or another screen
  const rules = rulesOf(src('styles/pipeline.css'));
  const SHARED = new Set(['btn', 'btn-ghost', 'btn-icon', 'chk-box', 'code', 'dotst', 'gg', 'inp', 'mono', 'panel', 'sw', 'tag', 'well']); // shared components placed inside this screen
  for (const [sel] of rules) {
    for (const m of sel.matchAll(/\.([A-Za-z][\w-]*)/g)) assert.ok(/^(pl|is)-/.test(m[1]) || SHARED.has(m[1]), `${sel}: .${m[1]} is neither the screen's own class nor a state of one`);
    // a state class never stands alone, and a shared class is only ever styled inside one of the screen's own
    for (const part of sel.split(',')) assert.match(part, /\.pl-|^\s*$/, `${part.trim()}: not anchored to a class of the screen`);
  }
  // the components give their states the same names
  for (const f of ['components/pipeline/EventLog.tsx', 'components/pipeline/SourceRows.tsx', 'components/pipeline/RunHistory.tsx', 'components/pipeline/AskStep.tsx']) {
    for (const m of src(f).matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\})/g)) {
      for (const c of (m[1] ?? m[2]).replace(/\$\{[^}]*\}/g, ' ').split(/\s+/).filter(Boolean)) {
        assert.ok(/^(pl|is)-/.test(c) || ['panel', 'panel-h', 'panel-b', 'chip', 'tbl', 'num', 't1', 'sr', 'lbl', 'mono', 'count', 'r', 'link', 'sw', 'well'].includes(c), `${f}: class "${c}" is not namespaced`);
      }
    }
  }
});

test('the Pipeline screen is wired for its layout: its stylesheet is imported once, and it lays itself out on a narrow viewport', () => {
  const index = src('index.css');
  assert.equal((index.match(/@import "\.\/styles\/pipeline\.css" layer\(components\);/g) || []).length, 1);
  assert.match(src('app/registry.ts'), /id: 'pipeline'[^}]*flow: true/, 'without flow the shell keeps the desktop frame on a phone');
  const css = src('styles/pipeline.css');
  assert.match(css, /@container plsrcs \(max-width: 899px\)/, 'the rows become cards by the width of the table, not of the window');
  assert.match(css, /\.pl-srcs \{[^}]*container: plsrcs \/ inline-size/);
  // the row buttons are not ink blocks: the gate stays the one solid block however many rows there are
  const rows = src('components/pipeline/SourceRows.tsx');
  assert.doesNotMatch(rows, /variant="primary"/, 'an ink button on every row competes with the gate');
  // the screen draws runs from the server's lists and the event stream, and names its sources in the file header
  const screen = src('screens/Pipeline.tsx');
  for (const k of ["queryKey: ['sources']", "queryKey: ['runs']", "queryKey: ['batch']", 'useRunStream(']) assert.ok(screen.includes(k), k);
  // the no-sources state points at files and commands that exist
  for (const f of ['apps/server/actiongate.sources.example.json', 'apps/server/README.md']) { assert.ok(screen.includes(f), f); assert.ok(statSync(join(studio, '..', '..', f)).size > 0, `${f} is missing`); }
  assert.match(read(join(studio, '..', 'server', 'README.md')), /ACTIONGATE_SOURCES/);
  assert.match(read(join(studio, '..', '..', 'package.json')), /"studio:server"/);
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// The turn surfaces (Agent, Dev conversation) and the shared layer: where a command is confirmed, where a request is
// closed, and the rules of the shared styles. Each check here names the code that does the thing, so that taking the
// thing out fails it (the asking, the one click, the one place that sends).
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════
const code = (rel) => src(rel).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
const count = (text, re) => (text.match(re) || []).length;

test('a command is confirmed on its card, once: no native dialog in the turn surfaces, and one way from the click to the execution', () => {
  // no native dialog in anything a turn is drawn or driven with
  for (const f of ['lib/useAgentTurns.ts', 'lib/turn.ts', 'lib/observation.ts', 'screens/Agent.tsx', 'screens/Dev.tsx', 'components/TurnView.tsx', 'components/ConfirmCard.tsx', 'components/GuardNotice.tsx', 'components/AnswerClaims.tsx', 'components/Claim.tsx', 'components/Seal.tsx']) {
    assert.doesNotMatch(code(f), /\b(?:window\.)?(?:confirm|prompt|alert)\(/, `${f}: a native dialog`);
  }
  // the hook is given no confirm step, and no text exists to ask one with
  const hook = code('lib/useAgentTurns.ts');
  assert.doesNotMatch(hook, /\bconfirm\s*:/, 'lib/useAgentTurns.ts passes a confirm step to the headless hook');
  assert.doesNotMatch(src('lib/confirm.ts'), /executeMessage/);
  // promotion and withdrawal are answered in the page: their rule takes that answer and has no dialog to fall back on
  const rules = code('lib/confirm.ts');
  assert.doesNotMatch(rules, /window\.prompt/);
  assert.equal(count(rules, /window\.confirm|\bconfirm\(/g), 0, 'lib/confirm.ts: no native dialog is left, not even as a default');
  // the click: the card's one live button calls onConfirm, the turn hands it onExec, the screens hand that to execute
  const card = code('components/ConfirmCard.tsx');
  assert.equal(count(card, /onClick=\{onConfirm\}/g), 1);
  assert.match(card, /<Button variant="decide" disabled=\{state === 'running' \|\| busy \|\| !input\} onClick=\{onConfirm\} title=\{note\}>\{CONFIRM_LABEL\}<\/Button>/, 'the button that runs the command: not while it runs, not while another operation does, not with an input that is not JSON');
  assert.match(card, /state === 'dismissed' && <>\s*<Button variant="decide" disabled>\{CONFIRM_LABEL\}<\/Button>/, 'a dismissed card cannot be confirmed');
  assert.equal(count(card, /variant="decide"/g), 2, 'the orange fill is the confirming button and nothing else');
  assert.match(card, /export const CONFIRM_LABEL = 'Confirm and run';/);
  assert.match(card, /pending: 'Waits for a person'/);
  const turnView = code('components/TurnView.tsx');
  assert.equal(count(turnView, /onConfirm=\{onExec\}/g), 1);
  for (const f of ['screens/Agent.tsx', 'screens/Dev.tsx']) {
    assert.equal(count(code(f), /onExec=\{\(\) => void execute\(t\)\}/g), 1, `${f}: the card's click is the execution`);
    assert.equal(count(code(f), /\bexecute\(/g), 1, `${f}: nothing else executes a pending command`);
  }
  // the wrapper notes when the click was sent and passes the turn as the card showed it (the hook refuses a stale card)
  assert.match(hook, /h\.patch\(t\.id, \(x\) => \(x\.executing \|\| x\.execObs \|\| !x\.out\?\.pendingAction \? x : stampConfirmation\(x, new Date\(\)\.toISOString\(\)\)\)\);\s*return h\.execute\(t\);/);
});

test('closing a request: the first button only opens the step, and Dev.close is sent from one place, its Confirm button', () => {
  const dev = code('screens/Dev.tsx');
  assert.equal(count(dev, /exec\('Dev\.close'/g), 1, 'one place sends Dev.close');
  assert.match(dev, /const close = async \(\) => \{\s*if \(!closing \|\| !closing\.reason\.trim\(\)\) return;[\s\S]*?await exec\('Dev\.close', \{ reqId: c\.reqId, reason: c\.reason\.trim\(\) \}\)/, 'and it sends nothing without the step being open and a reason given');
  assert.equal(count(dev, /\bclose\(\)/g), 1, 'close() is called from one place');
  assert.match(dev, /<Button variant="danger" loading=\{closing\.busy\} disabled=\{!closing\.reason\.trim\(\)\} onClick=\{\(\) => void close\(\)\}>Confirm · Close request<\/Button>/, 'the Confirm button of the step');
  const first = dev.split('\n').filter((l) => l.includes('>Close request…<'));
  assert.equal(first.length, 1);
  assert.match(first[0], /onClick=\{\(\) => setClosing\(\{ reqId: sel, reason: /, 'the first button opens the step');
  assert.doesNotMatch(first[0], /exec\(|close\(\)|mutate\(/, 'and sends nothing');
  assert.match(dev, /<Button disabled=\{closing\.busy\} onClick=\{\(\) => setClosing\(null\)\}>Cancel<\/Button>/, 'Cancel closes a step the person opened');
});

test('the request input stays usable while a turn runs, and both screens hand the turn the operator and the way back to the input', () => {
  for (const [f, id] of [['screens/Agent.tsx', 'Request'], ['screens/Dev.tsx', 'Change request']]) {
    const s = code(f);
    const area = s.match(/<textarea[\s\S]*?\/>/)?.[0] ?? '';
    assert.ok(area.includes(`aria-label="${id}"`), `${f}: the request input`);
    assert.doesNotMatch(area, /disabled=\{[^}]*busy/, `${f}: a disabled input drops the focus to the document`);
    assert.match(s, /<form className="\w+" data-composer /, `${f}: the form a waiting card may take the focus from`);
    const turnTag = s.match(/<TurnView [\s\S]*?\/>/)?.[0] ?? '';
    assert.ok(turnTag.includes('operator={operator}') && turnTag.includes('returnFocus={focusAsk}'), `${f}: the turn is given who confirms and where the focus returns`);
    assert.match(s, /if \(!v \|\| [^)]*busy[^)]*\) return;/, `${f}: a second request is not sent while a turn runs`);
  }
});

/** The rules of the stylesheets this half owns: the shared ones, the lanes, and what the Dev screen adds. */
const OWN_SHEETS = ['styles/base.css', 'styles/components.css', 'styles/agent.css', 'styles/dev.css'];

test('shared styles: the waiting card pulses once and only when the product put it there; its orange frame is its focus mark', () => {
  const css = src('styles/components.css');
  const rules = rulesOf(css);
  const ring = rules.filter(([sel]) => /\.cc-ring::after/.test(sel));
  assert.deepEqual(ring.map(([sel]) => sel), ['.cc.pulse[data-state="pending"] .cc-ring::after'], 'the halo exists only on a card that carries `pulse`');
  assert.match(ring[0][1], /animation:\s*ping 1\.8s ease-out 1 both/, 'one iteration');
  for (const [sel, body] of rules) if (/\.cc\b/.test(sel)) assert.doesNotMatch(body, /infinite/, `${sel}: a card never animates without end`);
  const noMotion = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}/g, '');
  assert.doesNotMatch(noMotion, /animation\s*:/, 'an animation outside the reduced-motion guard');
  // `pulse` is set by the card for the length of one pulse, from the same event as its entrance
  assert.match(src('components/ConfirmCard.tsx'), /const pulsing = useEntrance\(!!enter, 1900\);/);
  assert.match(src('components/TurnView.tsx'), /enter=\{live && state === 'pending'\}/, 'only a card the turn stopped at while this view watched');
  // the focus mark of a waiting card
  const focus = rules.find(([sel]) => sel === '.cc[data-state="pending"]:focus-visible, .cc[data-state="running"]:focus-visible');
  assert.ok(focus, 'the waiting card has a focus rule of its own');
  assert.match(focus[1], /outline:\s*none/);
  assert.match(focus[1], /box-shadow:\s*0 0 0 3px var\(--person-line\)/);
});

test('shared styles: red is never the fill of a destructive action, and the README states the rule', () => {
  for (const f of OWN_SHEETS) {
    for (const [sel, body] of rulesOf(src(f))) {
      if (/\.btn-danger/.test(sel)) assert.doesNotMatch(body, /background(-color)?\s*:\s*var\(--refuse/, `${f} ${sel}: a red fill on a destructive button`);
    }
  }
  const danger = rulesOf(src('styles/components.css')).filter(([sel]) => /\.btn-danger/.test(sel));
  assert.ok(danger.some(([sel, body]) => sel === '.btn-danger' && /border-color:\s*var\(--refuse-line\)/.test(body) && /color:\s*var\(--refuse-text\)/.test(body)), 'its label and its outline are red');
  // the step that closes a request is a person's decision: framed in orange like the others, not on a red ground
  const close = rulesOf(src('styles/dev.css')).find(([sel]) => sel === '.dd-close');
  assert.match(close[1], /background:\s*var\(--person-wash\)/);
  assert.match(close[1], /border-bottom-color:\s*var\(--person-line\)/);
  assert.match(read(join(studio, 'README.md')), /destructive action[^.]*red[^.]*outline[^.]*never a fill/i);
});

test('shared styles: three radii, weight 700 for the screen title and the verb of a lane title only, lane titles of 20 px', () => {
  for (const f of OWN_SHEETS) {
    const css = src(f).replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of css.matchAll(/border-radius\s*:\s*([^;}]+)/g)) {
      for (const part of m[1].trim().split(/\s+/)) assert.match(part, /^(var\(--r-(1|2|pill)\)|50%|0)$/, `${f}: border-radius ${m[1].trim()} is not one of the three radii (a circle and a square aside)`);
    }
    // weight 700: in a `font` shorthand or a `font-weight`
    for (const [sel, body] of rulesOf(css)) {
      if (/font(-weight)?\s*:\s*(700|bold|var\(--w-bold\))/.test(body)) assert.match(sel, /^(\.scr-title|\.lane-t b)$/, `${f} ${sel}: weight 700 outside the largest heading and the verb of a lane title`);
    }
  }
  assert.match(src('styles/base.css'), /\nb, strong \{ font-weight: var\(--w-semibold\); \}/, 'emphasis inside text is 600');
  // the lane title is one shared class; the lanes and the Dev screen only take it down to 16 px where they are narrow
  const shared = rulesOf(src('styles/components.css')).find(([sel]) => sel === '.lane-t');
  assert.match(shared[1], /font:\s*500 var\(--t-20\)\/1 var\(--font-sans\)/);
  for (const f of ['styles/agent.css', 'styles/dev.css']) {
    const sizes = [...src(f).replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/\.lane-t[^{]*\{([^}]*)\}/g)].flatMap((m) => [...m[1].matchAll(/font(?:-size)?\s*:\s*([^;]+)/g)].map((x) => x[1].trim()));
    for (const size of sizes) assert.equal(size, 'var(--t-16)', `${f}: a lane title of ${size}`);
  }
  assert.match(src('styles/agent.css'), /@container turn \(max-width: 1099px\) \{[\s\S]*?\.lane-t \{ font-size: var\(--t-16\); \}/, '16 px only once the lanes fold');
  assert.equal(count(src('screens/Dev.tsx'), /<h3 className="lane-t">The gates <b>check<\/b><\/h3>/g), 2, 'the Dev gate block carries the shared title');
  assert.doesNotMatch(src('screens/Dev.tsx'), /lane-h/);
  assert.equal(count(src('index.css'), /@import "\.\/styles\/dev\.css" layer\(components\);/g), 1);
});

// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// The knowledge screens (Nodes, Query, Graph, Pipeline) and the shell after the review of 2026-12-07: one vocabulary for
// what waits for a person, the scales of the design system in their stylesheets, a way past the rail.
// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
const KB_FILES = ['screens/Nodes.tsx', 'screens/Query.tsx', 'screens/Graph.tsx', 'screens/Pipeline.tsx', 'components/DecisionCard.tsx', 'components/NodeReader.tsx', 'components/VirtualList.tsx',
  'components/graph/GraphDetail.tsx', 'components/graph/GraphLegend.tsx', 'components/pipeline/AskStep.tsx', 'components/pipeline/EventLog.tsx', 'components/pipeline/RunHistory.tsx', 'components/pipeline/SourceRows.tsx',
  'lib/review.ts', 'lib/cite.ts', 'lib/graph.ts', 'lib/graph-layout.ts', 'lib/graph-camera.ts', 'lib/graph-gl.ts', 'lib/graph-view.ts', 'lib/pipeline.ts', 'lib/useWaiting.ts', 'lib/ingest.ts', 'app/Shell.tsx'];
const KB_SHEETS = ['styles/screens.css', 'styles/graph.css', 'styles/pipeline.css', 'styles/shell.css'];

test('what waits for a person has one name on the knowledge screens: pending review, verify again, and no other', () => {
  // the words the review found for the same two things, screen by screen; none of them is left in what a person reads
  const OTHER = /to verify again\b|read (?:it |them )?again\b|to review (?:it|them)\b|\bawaiting\b|wait(?:s)? for a person to (?:read|review)/i;
  for (const f of KB_FILES) { const m = src(f).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '').match(OTHER); assert.equal(m?.[0] ?? null, null, `${f}: "${m?.[0]}"`); }
  // the two names are written once, and the screens take them from there
  const review = src('lib/review.ts');
  assert.match(review, /WAIT_LABEL: Record<WaitKind, string> = \{ pending: 'pending review', reverify: 'verify again' \}/);
  for (const f of ['app/Shell.tsx', 'screens/Nodes.tsx', 'screens/Graph.tsx', 'screens/Pipeline.tsx', 'screens/Query.tsx', 'components/graph/GraphLegend.tsx', 'components/graph/GraphDetail.tsx', 'components/DecisionCard.tsx']) assert.ok(src(f).includes('WAIT_LABEL'), `${f} writes the names itself`);
  // the count is the one rule too: the rail, the Nodes badge and queues and the Pipeline take it from useWaiting, the graph from waitKindOf
  for (const f of ['app/Shell.tsx', 'screens/Nodes.tsx', 'screens/Pipeline.tsx']) assert.match(src(f), /useWaiting\(dom\.param, stats\.data/, `${f} counts by itself`);
  assert.match(src('lib/graph.ts'), /const kind = waitKindOf\(x, marked\.has\(x\.id\)\);/);
  assert.doesNotMatch(src('app/Shell.tsx'), /byGrade\.INFERRED/, 'the rail does not add grades up by itself');
  // what ingest wrote is "written": the Pipeline says "promoted" only of what a person promoted (the inherit result)
  for (const f of ['components/pipeline/EventLog.tsx', 'components/pipeline/RunHistory.tsx', 'components/pipeline/SourceRows.tsx']) assert.doesNotMatch(src(f).replace(/c\.promoted|counts\.promoted|\/\*[\s\S]*?\*\//g, ''), /promoted/i, `${f}: a count of what ingest wrote is called promoted`);
  const pipeScreen = src('screens/Pipeline.tsx');
  assert.doesNotMatch(pipeScreen, /promoted[ :]*\$?\{\s*c(?:ounts)?\.promoted/, 'the Pipeline screen calls what ingest wrote promoted');
  assert.match(pipeScreen, /written \$\{c\.promoted\}/, 'the end of a run is announced as written');
  // the gate judges: no screen says that it cites or proves
  for (const f of KB_FILES) assert.doesNotMatch(src(f), /[Tt]he gate <b>(cites|proves)<\/b>/, f);
  assert.match(src('screens/Query.tsx'), /The gate <b>judges<\/b><\/h2>\s*<span className="lane-s">a citation of each hit<\/span>/);
  assert.match(src('components/pipeline/SourceRows.tsx'), /className="pl-gate-t">The gate <b>judges<\/b>/);
});

test('the knowledge screens keep the scales: three radii, weight 700 for the verb of a lane title only, lane titles at 20 px', () => {
  for (const f of KB_SHEETS) {
    const css = src(f).replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of css.matchAll(/border-radius\s*:\s*([^;}]+)/g)) for (const part of m[1].trim().split(/\s+/)) assert.match(part, /^(0|50%|var\(--r-(1|2|pill)\))$/, `${f}: a radius off the scale (${m[1].trim()})`);
    for (const [sel, body] of rulesOf(css)) if (/font(-weight)?\s*:[^;]*\b700\b/.test(body)) assert.match(sel, /^\.(lane-h|gband-t|pl-gate-t) b$/, `${f}: weight 700 outside the verb of a lane title (${sel})`);
  }
  const screens = src('styles/screens.css');
  assert.match(screens, /\.lane-h \{ font: 500 var\(--t-20\)/, 'a lane title is 20 px');
  assert.match(src('styles/pipeline.css'), /\.pl-gate-t \{ font: 500 var\(--t-20\)/, 'the Pipeline\'s gate title too');
  // the names over the graph draw no radius of their own either
  assert.doesNotMatch(src('lib/graph-view.ts'), /roundRect\(/);
  // CJK text is not broken inside a word, on every screen
  assert.match(src('styles/shell.css'), /\.main \{[^}]*word-break: keep-all/);
  // a card the person opened does not pulse, and the focus that moves to it takes the orange frame as its mark
  assert.match(screens, /\.dc \.cc-ring::after \{ content: none; \}/);
  assert.match(screens, /\.dc\[data-state="pending"\]:focus-visible \{ outline: none; \}/);
});

test('the shell: the first tab stop leads past the rail, and it does not touch the address', () => {
  const shell = src('app/Shell.tsx');
  const first = shell.slice(shell.indexOf('<div className="shell">'));
  assert.ok(first.indexOf('className="skip"') > 0 && first.indexOf('className="skip"') < first.indexOf('<aside className="rail"'), 'the skip link comes before the rail');
  assert.match(shell, /<a className="skip" href="#main" onClick=\{\(e\) => \{ e\.preventDefault\(\); main\.current\?\.focus\(\); \}\}>Skip to the screen<\/a>/, 'the hash is the router\'s: the link moves the focus itself');
  assert.match(shell, /<main className="main" id="main" tabIndex=\{-1\} ref=\{main\}>/);
  assert.match(src('styles/shell.css'), /\.skip:not\(:focus\) \{[^}]*clip-path: inset\(50%\)/, 'out of sight until it has the focus');
});

test('nothing is polled by a knowledge screen that is not the one on show', () => {
  for (const [f, gate] of [['screens/Pipeline.tsx', /every\(|visible \? \d+ : false/], ['screens/Nodes.tsx', /visible \? \d+ : false|queryKey: \['health'\]/], ['lib/useWaiting.ts', /visible \? \d+ : false/]]) {
    const ls = src(f).split('\n').filter((l) => /refetchInterval\s*:/.test(l));
    assert.ok(ls.length > 0, `${f}: no polling found`);
    for (const l of ls) assert.match(l, gate, `${f}: polls whether or not the screen is on show: ${l.trim().slice(0, 100)}`);
  }
  assert.match(src('screens/Pipeline.tsx'), /const every = \(ms: number\) => \(visible \? ms : false as const\);/);
  assert.match(src('screens/Graph.tsx'), /if \(!activeRun \|\| !visible\) return;/, 'a hidden graph does not follow a run');
});

test('one reader for a node on Nodes, Query and Graph; one wording for the way to another screen', () => {
  for (const f of ['screens/Nodes.tsx', 'screens/Query.tsx', 'components/graph/GraphDetail.tsx']) {
    assert.match(src(f), /<NodeReader node=/, `${f} does not use the reader`);
    assert.match(src(f), /<Empty title="No node is open"/, `${f}: another empty state`);
    assert.match(src(f), /<ReaderLinks node=/, `${f}: its own links to other screens`);
  }
  // one component writes the way to another screen, with one wording
  assert.match(src('components/ScreenLink.tsx'), /review && to === 'nodes' \? 'Review in Nodes' : `Open in \$\{SCREEN_NAME\[to\]\}`/);
  for (const f of KB_FILES) assert.doesNotMatch(src(f).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''), />\s*(Open in Nodes|Open in Graph|Review in Nodes|Review|Graph)\s*<\/(Button|button|a)>/, `${f}: a link to another screen with its own wording`);
  // the knowledge screens keep no copy of what the shared layer provides
  for (const f of KB_FILES) assert.doesNotMatch(src(f), /merge: replace with the shared helper|components\/local|from '\.\.?\/local'/, f);
  // a partition is written as its id on the canvas too
  assert.doesNotMatch(src('lib/graph-view.ts'), /toUpperCase\(\)/);
});
