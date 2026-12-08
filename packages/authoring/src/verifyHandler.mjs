// @cosmo-loop/action-gate-authoring — static output gate (stage 2): a regression check of genHandler output.
//  ★★ What it is, stated honestly: a set of presence and absence checks on the source text. It confirms that a generated
//     file still has the structure genHandler emits, that its SQL carries no verb the generator never emits, that write SQL
//     sits in a command, and that each write statement *contains* the tenant guard and the identity binding. It does not
//     parse SQL or JavaScript and does not prove what the statements do; a source shaped to pass it can still be wrong.
//     Safety rests on genHandler being the author (it re-validates its whole input and emits a fixed set of shapes);
//     this check catches a generator regression or a hand edit of a "do not edit" file. Never use it as a standalone
//     safety gate for free-form or model-written handler code.
//     Known limit of the text scan: it understands comments and string/template literals, not the full grammar; a
//     construct it cannot model ('/' outside a comment, any other use of ctx) is refused rather than interpreted.
//  The checks look at code and SQL separately: quoted string literals (desc, input specs, messages) and comments are
//  not scanned as code, and the SQL checks look only inside template literals.

// Splits a source into code (string literals replaced by '§n' placeholders, template literals by `§Tn`, comments
// removed), the string literal values and the template literal bodies.
function scan(src) {
  let code = '';
  const strs = [], tmpls = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { const j = src.indexOf('*/', i + 2); i = j < 0 ? n : j + 2; code += ' '; continue; }
    if (c === '\'' || c === '"') {
      let j = i + 1, v = '';
      while (j < n && src[j] !== c && src[j] !== '\n') { if (src[j] === '\\') { v += src[j] + (src[j + 1] ?? ''); j += 2; } else v += src[j++]; }
      strs.push(v); code += `${c}§${strs.length - 1}${c}`; i = j + 1; continue;
    }
    if (c === '`') {
      let j = i + 1, v = '';
      while (j < n && src[j] !== '`') { if (src[j] === '\\') { v += src[j] + (src[j + 1] ?? ''); j += 2; } else v += src[j++]; }
      tmpls.push(v); code += `\`§T${tmpls.length - 1}\``; i = j + 1; continue;
    }
    code += c; i++;
  }
  return { code, strs, tmpls };
}

export function verifyHandler(src) {
  const e = [];
  if (typeof src !== 'string') return ['source must be a string'];
  const { code, strs, tmpls } = scan(src);
  const prop = (k) => { const m = code.match(new RegExp(`(?:^|[\\s,{])${k}:\\s*'§(\\d+)'`)); return m ? strs[Number(m[1])] : undefined; };
  // a property declared twice would be read here as the first and at run time as the last
  for (const k of ['name', 'kind', 'permission', 'scopeExempt', 'scope', 'input', 'run']) {
    if ((code.match(new RegExp(`(?:^|[\\s,{])(?:async\\s+)?${k}\\s*[:(]`, 'g')) ?? []).length > 1) e.push(`property ${k} is declared more than once`);
  }

  // structure
  if (!/export default\s+defineHandler\s*\(/.test(code)) e.push('export default defineHandler(...) is required');
  const name = prop('name');
  if (!name || !/^[A-Z][A-Za-z0-9]*\.[a-z][A-Za-z0-9]*$/.test(name)) e.push('name must have the form Domain.action');
  const kind = prop('kind');
  if (kind !== 'query' && kind !== 'command') e.push("kind must be 'query'|'command'");
  const permission = prop('permission');
  if (!permission) e.push('a permission is required');
  // a command must declare its scope decision explicitly (no silent omission; mirrors the runtime lintScopeDecl)
  if (kind === 'command' && !prop('scopeExempt') && !/(?:^|[\s,{])scope:\s*\{/.test(code)) e.push('a command must declare scope or scopeExempt');
  if (!/async run\s*\(\s*ctx\s*,\s*input\s*\)/.test(code)) e.push('run(ctx, input) signature is required');
  if (!/\breturn\b/.test(code)) e.push('return is required');
  if (!/ctx\.db\(/.test(code)) e.push('DB access must go through ctx.db');
  // SQL is always one template literal followed by a parameter array, never a string built at run time
  if (/ctx\.db\((?!`§T\d+`,\s*\[)/.test(code)) e.push('ctx.db must be called with a template literal and a parameter array');
  if (!/const uid = Number\(ctx\.user\.id\);/.test(code)) e.push('the principal id must be read from ctx.user.id');

  // forbidden constructs in the code (string literals and comments excluded)
  const imports = code.match(/\bimport\b/g) ?? [];
  const forbidCode = [
    [imports.length !== 1 || !/^\s*import \{ defineHandler \} from '§\d+';/m.test(code), 'the only import allowed is defineHandler (DB access through ctx.db only)'],
    [/\brequire\b|\bimport\s*\(/.test(code), 'require() and dynamic import() are forbidden (DB access through ctx.db only)'],
    [/\bprocess\b|\bglobalThis\b|\beval\b|\bFunction\b/.test(code), 'process, globalThis, eval and Function are forbidden'],
    [/\bnew\s+(?!Error\s*\()/.test(code), 'constructing objects is forbidden (only new Error)'],
    [/\breq\b|\brequest\b/.test(code), 'direct req/request access is forbidden (identity is sealed in ctx.user)'],
    [/ctx\.user\s*(\.\s*\w+\s*)?=[^=]/.test(code), 'mutating ctx.user is forbidden'],
    [/\bconsole\b/.test(code), 'console.* is forbidden (use ctx.log)'],
    [tmpls.some((t) => t.includes('${')), 'template interpolation (${...}) is forbidden — values only via parameter binding (injection barrier)'],
    [/\.\s*raw\b|[\w)\]]\s*`§T/.test(code), 'tagged templates are forbidden'],
    // The scanner does not know regular expression literals: a quote inside one would shift what it reads as a string.
    //  Generated code has no division and no regex, so any '/' left in the code region is refused outright.
    [/\//.test(code), "'/' in code is forbidden (no division or regular expression literal is ever generated)"],
    // ctx is used in exactly two ways: the one ctx.db(...) call and ctx.user.id. Aliasing (const d = ctx.db),
    //  destructuring or bracket access (ctx['db']) would move a DB call out of sight of the checks above.
    [/\bctx\b/.test(code.replace(/async run\s*\(\s*ctx\s*,/, '').replace(/\bctx\.db\(/g, '').replace(/\bctx\.user\.id\b/g, '')), 'ctx may only be used as ctx.db(...) and ctx.user.id'],
    [(code.match(/\bctx\.db\(/g) ?? []).length > 1, 'exactly one ctx.db(...) call is allowed'],
    [/\barguments\b|\bthis\b/.test(code), 'arguments and this are forbidden'],
  ];
  for (const [bad, msg] of forbidCode) if (bad) e.push(msg);

  // forbidden constructs in the SQL: verbs and syntax the generator never emits
  const forbidSql = [
    [/\b(DROP|ALTER|CREATE)\b/i, 'DDL is forbidden (DROP/ALTER/CREATE) — a verb the generator never emits'],
    [/\bTRUNCATE\b/i, 'TRUNCATE is forbidden — a verb the generator never emits'],
    [/\b(COPY|CALL|EXECUTE|MERGE)\b/i, 'COPY/CALL/EXECUTE/MERGE are forbidden — statements the generator never emits'],
    [/\b(GRANT|REVOKE)\b/i, 'privilege SQL (GRANT/REVOKE) is forbidden'],
    [/;|--|\/\*/, 'statement separators and SQL comments are forbidden'],
    [/\bU&|\\/i, 'escapes (U& literals, backslashes) are forbidden in SQL'],
    [/"/, 'quoted identifiers are forbidden (the generator emits lower-case unquoted identifiers)'],
  ];
  for (const [re, msg] of forbidSql) if (tmpls.some((t) => re.test(t))) e.push(msg);

  // ★ write SQL ⇒ kind 'command' (a query runs without confirmation and without audit), and each write statement
  //  contains the tenant guard and the identity binding (presence only — see the header).
  const writes = tmpls.filter((t) => /\b(INSERT|UPDATE|DELETE)\b/i.test(t));
  if (writes.length && kind !== 'command') e.push('write SQL (INSERT/UPDATE/DELETE) requires kind: \'command\'');
  for (const t of tmpls) {
    if (!/me\.user_id\s*=\s*\$1\b/.test(t)) e.push('every statement requires the identity binding me.user_id = $1');
    if (/\b(UPDATE|DELETE)\b/i.test(t) && !/\bt\.tenant_id\s*=\s*me\.tenant_id\b/.test(t)) e.push('UPDATE/DELETE requires the tenant guard t.tenant_id = me.tenant_id');
  }
  if (!/\[uid\b/.test(code)) e.push('$1 must be bound to uid (the sealed principal id)');
  return e;
}
