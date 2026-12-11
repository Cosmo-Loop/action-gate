/**
 * examples/knowledge/cite-source — the authoring citation check (packages/core/src/knowledge/cite.ts).
 *  Claim: every host rule that matches a generated source must point at an existing, verified node; the verdict is the same on
 *  every call, comments do not count as use, and code after a '//' or '/*' inside a literal is still checked.
 *  Run (repo root): npx tsx examples/knowledge/cite-source.ts
 */
import { tokenize } from '../../packages/core/src/index';
import { citeSource, citeShell, citeHandoff } from '../../packages/core/src/cite/index';
import * as entry from '../../packages/core/src/index';
import * as citeEntry from '../../packages/core/src/cite/index';
import * as knowledgeGate from '../../packages/core/src/knowledge/gate';
import { stripComments } from '../../packages/core/src/knowledge/cite';
import type { KB, KbNode } from '../../packages/core/src/index';
import type { CiteRule } from '../../packages/core/src/cite/index';

let pass = 0, tot = 0;
// The bound of a check that guards against time in the square of the input. At 1 MB that would take hours, so the bound is
// far above a normal run (one to three seconds for the slowest input, more on a busy machine) and still far below a regression.
const LINEAR_MS = 20000;
const chk = (l: string, c: boolean, e = '') => { tot++; if (c) pass++; console.log(`  ${c ? '✅' : '❌'} ${l}${e ? '   → ' + e : ''}`); };

const node = (id: string, status: string, body: string): KbNode => ({ id, title: id, status, source: 't', type: 'rule', tier: 'framework', body, tokens: new Set(tokenize(body)) });
const kb: KB = {
  'db/query-helper': node('db/query-helper', 'verified', 'Reads go through ctx.db.query with bound parameters.'),
  'db/raw-draft': node('db/raw-draft', 'draft', 'Raw SQL is under review.'),
};
const RAW: CiteRule = { used: 'rawSql', test: /ctx\.db\.raw\(/, node: 'db/raw-draft' };
const QUERY: CiteRule = { used: 'query', test: /ctx\.db\.query\(/, node: 'db/query-helper' };

console.log('== verdicts ==');
const ok = citeSource('const r = await ctx.db.query("select 1", []);', kb, [QUERY, RAW]);
chk('a used pattern mapped to a verified node is grounded', ok.ok && ok.grounded.length === 1 && ok.cites[0] === 'db/query-helper', JSON.stringify(ok));
const draft = citeSource('ctx.db.raw("drop")', kb, [RAW]);
chk('mapped to a draft node → UNVERIFIED', !draft.ok && draft.ungrounded[0]?.reason === 'UNVERIFIED(draft)');
const fab = citeSource('ctx.db.raw("x")', kb, [{ ...RAW, node: 'no/such' }]);
chk('mapped to a missing node → FABRICATED', !fab.ok && /FABRICATED/.test(fab.ungrounded[0]?.reason ?? ''));
const proto = citeSource('ctx.db.raw("x")', kb, [{ ...RAW, node: 'constructor' }]);
chk('an inherited key is not a node → FABRICATED', !proto.ok && /FABRICATED/.test(proto.ungrounded[0]?.reason ?? ''), JSON.stringify(proto.ungrounded));
const unm = citeSource('ctx.db.raw("x")', kb, [{ ...RAW, node: '' }]);
chk('a rule without a node → unmapped, not ok', !unm.ok && unm.unmapped[0] === 'rawSql');
chk('no rules → nothing to check (ok)', citeSource('ctx.db.raw("x")', kb, []).ok === true);
const twin = citeSource('ctx.db.raw("x")', kb, [RAW, { used: 'rawSql', test: /never-matches/, node: 'db/query-helper' }]);
chk('two rules with the same `used`: the one that matched is judged on its own node', !twin.ok && twin.grounded.length === 0 && twin.ungrounded[0]?.node === 'db/raw-draft', JSON.stringify(twin));

console.log('\n== stateful regex flags ==');
const G: CiteRule = { ...RAW, test: /ctx\.db\.raw\(/g };
const runs = [1, 2, 3, 4].map(() => citeSource('const x = ctx.db.raw("drop");', kb, [G]).ok);
chk('a /g rule gives the same verdict on every call', runs.every((v) => v === false), JSON.stringify(runs));
const Y: CiteRule = { ...RAW, test: /ctx\.db\.raw\(/y };
chk('a /y rule still matches mid-source', citeSource('const x = ctx.db.raw("drop");', kb, [Y]).ok === false);
const ho = citeHandoff('', ['ctx.db.raw(1)', 'ctx.db.raw(2)', 'ctx.db.raw(3)'], kb, { handler: [G] });
chk('citeHandoff: every handler judged alike with a /g rule', ho.handlers.every((h) => !h.ok) && !ho.ok, JSON.stringify(ho.handlers.map((h) => h.ok)));

console.log('\n== comments vs literals ==');
chk('a use inside a line comment does not count', citeSource('// ctx.db.raw("x") is forbidden\nconst a = 1;', kb, [RAW]).ok === true);
chk('a use inside a block comment does not count', citeSource('/* ctx.db.raw("x") */ const a = 1;', kb, [RAW]).ok === true);
chk('★code after "http://" in a string is still checked', citeSource('const u = "http://x"; const r = ctx.db.raw("drop");', kb, [RAW]).ok === false);
chk('★code between "/*" and "*/" strings is still checked', citeSource('const a = "/*"; ctx.db.raw("drop"); const b = "*/";', kb, [RAW]).ok === false);
chk('★code after a regex literal containing // is still checked', citeSource('const re = /\\/\\//; ctx.db.raw("drop");', kb, [RAW]).ok === false);
chk('★code after a template with // and an interpolation is still checked', citeSource('const t = `http://${host}/x`; ctx.db.raw("drop");', kb, [RAW]).ok === false);
chk('division followed by a comment strips the comment only', stripComments('const a = b / c; // ctx.db.raw()') === 'const a = b / c; ');
chk('an unterminated block comment keeps the rest (does not hide it)', citeSource('/* open ctx.db.raw("x")', kb, [RAW]).ok === false);
chk('citeShell is citeSource', JSON.stringify(citeShell('ctx.db.raw(1)', kb, [RAW])) === JSON.stringify(citeSource('ctx.db.raw(1)', kb, [RAW])));

console.log('\n== ★every JavaScript line terminator ends a line comment ==');
for (const [name, src] of [
  ['U+2028', '// note\u2028ctx.db.raw("drop");\nvar a = 1;'],
  ['U+2029', '// note\u2029ctx.db.raw("drop");'],
  ['a bare CR', 'var a = 1; // note\rctx.db.raw("drop");\rvar b = 2;'],
  ['CRLF', 'var a = 1; // note\r\nctx.db.raw("drop");'],
] as [string, string][]) chk(`code after ${name} is checked (JavaScript runs it)`, citeSource(src, kb, [RAW]).ok === false);
chk('stripComments gives LF line ends', stripComments('a;\r\nb;\rc;\u2028d;') === 'a;\nb;\nc;\nd;');

console.log('\n== ★a regular expression after a statement head is a regular expression ==');
for (const src of ['if (ok) /\\/*/.test(s);\nctx.db.raw("drop");\nvar end = "*/";', 'if (ok) /\\/\\//.test(s); ctx.db.raw("drop");', 'while (x) /[/*]/.exec(s);\nctx.db.raw("drop");\n"*/";',
  'for (;;) /a\\/\\//.test(s); ctx.db.raw("drop");', 'if(ok)/\\/*/.test(s);ctx.db.raw("drop");/**/',
  // any amount of white space or line breaks between the keyword and '(' (a fixed window used to lose the keyword)
  'if              (ok) /\\/*/.test(s);\nctx.db.raw("drop");\nvar end = "*/";', 'while             (!ok) /\\/*/.test(s);\nctx.db.raw("drop");\nvar end = "*/";',
  'if\n\n\n\n\n\n\n\n\n\n\n\n\n(ok) /\\/*/.test(s);\nctx.db.raw("drop");\nvar end = "*/";', 'if /* a long explanatory note */\n   (ok) /\\/*/.test(s);\nctx.db.raw("drop");\nvar end = "*/";'])
  chk(`code after ${JSON.stringify(src.split('\n')[0])} is checked`, citeSource(src, kb, [RAW]).ok === false);
chk('control: a division after a call is still a division (its comment is removed)', stripComments('const a = f(x) / 2; // ctx.db.raw()') === 'const a = f(x) / 2; ');
chk('control: a comment after the statement head is still a comment', citeSource('if (ok) // ctx.db.raw("x")\n  run();', kb, [RAW]).ok === true && citeSource('if (ok) /* ctx.db.raw("x") */ run();', kb, [RAW]).ok === true);

console.log('\n== the scanner keeps literals whole ==');
chk('a character class with slashes does not end the regular expression early', citeSource('const re = /[///]/; ctx.db.raw("x");', kb, [RAW]).ok === false);
chk('a regular expression after return is read as one', citeSource('function f(x) { return /\\/\\//.test(x) } ctx.db.raw("x");', kb, [RAW]).ok === false);
chk('an escaped quote does not end a string', citeSource('const s = "a\\"// "; ctx.db.raw("x");', kb, [RAW]).ok === false);
chk('template text after an interpolation is template text', citeSource('const t = `${a}//`; ctx.db.raw("x");', kb, [RAW]).ok === false);

console.log('\n== grounding is per rule and per source ==');
const review: KB = { ...kb, 'db/raw-review': node('db/raw-review', 'review', 'Raw SQL under review.') };
chk('a node in any status other than verified is UNVERIFIED (not only draft)', citeSource('ctx.db.raw(1)', review, [{ ...RAW, node: 'db/raw-review' }]).ungrounded[0]?.reason === 'UNVERIFIED(review)');
chk('two rules with the same used that both match are both judged', citeSource('ctx.db.raw(1)', kb, [{ ...RAW, node: 'db/query-helper' }, RAW]).ok === false);
const OKQ = QUERY;
chk('citeHandoff: one ungrounded handler makes the handoff not ok', citeHandoff('', ['ctx.db.query(1)', 'ctx.db.raw(1)'], kb, { handler: [OKQ, RAW] }).ok === false);
chk('citeHandoff: an ungrounded shell makes the handoff not ok', citeHandoff('ctx.db.raw(1)', ['ctx.db.query(1)'], kb, { shell: [RAW], handler: [OKQ] }).ok === false);

console.log('\n== a \'/\' the scanner cannot place is read both ways ==');
for (const [label, src] of [
  ['for await (…) /re/', 'for await (const x of xs) /\\/*/.test(s);\nctx.db.raw("drop");\nvar end = "*/";'],
  ['postfix ++ then a division', 'var q = i++ / 2; var u = "x/ //"; ctx.db.raw("drop");'],
  ['postfix -- then a division', 'var q = i-- / 2; var u = "x/ //"; ctx.db.raw("drop");'],
  ['a block or object literal, then a division', 'var q = {} / 1; var u = "x/ //"; ctx.db.raw("drop");'],
  ['a property named in, then a division', 'var q = o.in / 2; var u = "x/ //"; ctx.db.raw("drop");'],
  ['a property named of, then a division', 'var q = o.of / 2; var u = "x/ //"; ctx.db.raw("drop");'],
  ['an identifier named of, then a division', 'var of = 4; var q = of / 2; var u = "x/ //"; ctx.db.raw("drop");'],
  ['yield as an identifier', 'var yield_ = 1; var q = yield / 2; var u = "x/ //"; ctx.db.raw("drop");'],
  ['over several lines', 'var q = i++ / 2; var u = "x/ /*";\nctx.db.raw("drop");\nvar v = "*/";'],
  ['a keyword after a line break without a semicolon', 'var a = b\nreturn /\\/*/.test(s)\nctx.db.raw("drop");\nvar end = "*/";'],
] as [string, string][]) {
  const r = citeSource(src, kb, [RAW]);
  chk(`★${label}: the code after it is still checked (the draft rule matches)`, r.ok === false && r.ungrounded.length === 1, JSON.stringify(stripComments(src)));
}
chk('a comment where no \'/\' is in doubt is still not a use', citeSource('var q = i / 2; // ctx.db.raw("drop")\nif (a) {} /* ctx.db.raw(1) */', kb, [RAW]).ok === true);
// Where a '/' is in doubt, a comment after it on the same line may count as a use in one reading: the closed side (the rule's node
//  must be grounded), never a hidden use.
chk('…and where one is, a comment on that line may count as a use (the closed side)', citeSource('var q = i++ / 2; // ctx.db.raw("drop")', kb, [RAW]).ok === false);

console.log('\n== the scanner is linear in the source ==');
{
  // the old scanner looked back into the text it had built at every '(' and after every identifier: 400 KB took seconds
  const time = (src: string) => { const t0 = Date.now(); citeSource(src, kb, [RAW, QUERY]); return Date.now() - t0; };
  for (const [label, unit] of [['f(a);\\n lines', 'f(a);\n'], ['f( repeated', 'f('], ['a/ repeated', 'a/'], ['if   ( repeated', 'if   (']] as [string, string][]) {
    const src = unit.repeat(Math.ceil(1_000_000 / unit.length));
    const ms = time(src);
    chk(`1 MB of ${label} is checked in linear time`, ms < LINEAR_MS, `${ms} ms`);
  }
  // a long run of white space inside one literal or an unclosed comment: the scanner must not search it again from every position
  for (const [label, src] of [['a string', `"${' '.repeat(200_000)}x"`], ['a template', `\`${' '.repeat(200_000)}x\``], ['a regular expression', `a = /${' '.repeat(200_000)}x/`],
    ['an unclosed block comment', `/*${' '.repeat(200_000)}x`]] as [string, string][]) {
    const ms = time(src);
    chk(`★200 KB of white space inside ${label} is checked in linear time`, ms < LINEAR_MS, `${ms} ms`);
  }
}

console.log('\n== removed API ==');
chk('citeSvc (it could not receive rules and passed every source) is gone: no entry and no module exports it', !('citeSvc' in entry) && !('citeSvc' in citeEntry) && !('citeSvc' in knowledgeGate));
chk('the citation check is an entry of its own: it exports the four functions, and the package root none of them',
  Object.keys(citeEntry).sort().join(',') === 'citeHandler,citeHandoff,citeShell,citeSource' && Object.keys(citeEntry).every((n) => !(n in entry)), Object.keys(citeEntry).sort().join(','));

console.log(`\n${pass}/${tot} PASS`);
process.exit(pass === tot ? 0 : 1);
