// @cosmo-loop/action-gate-authoring — generator. hreq (closed-catalog spec) → @cosmo-loop/action-gate defineHandler (.ts).
//  genHandler does not trust its caller: it re-runs the whole input check (the same one validateHreq runs; the permission
//  catalogue too when cat.perms is given) and throws on any problem, so calling it without validateHreq cannot emit a handler
//  the input gate would have refused. After that check every value is a bound parameter ($1..), every SQL identifier is a
//  lower-case catalogue identifier, every input is read as input["key"], and the acting user's identity comes only from the
//  sealed ctx.user. Permission and audit are applied by runHandler.
//  ★ Domain-agnostic: the algorithm is core. The catalog (wl), schema name (schema) and emit path (runtimeImport) **must be injected by the domain**.
//  ★ Fixed SQL shape: <schema>.app_user(user_id integer, tenant_id) and a tenant_id column on every catalogue table; the
//    principal id must be the decimal string of app_user.user_id. Handlers are tenant-scoped only; a host scope dimension
//    (department, line, branch, ...) is not enforced by generated code.
import { OPS, RUNTIME_IMPORT_RE, isSqlIdent } from './grammar.mjs';
import { hreqErrors } from './validateHreq.mjs';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function genHandler(h, cat) {
  const { wl, perms, schema, runtimeImport = '@cosmo-loop/action-gate' } = cat ?? {};
  if (!isObj(wl)) throw new Error('genHandler: cat.wl (catalogue) must be injected');
  if (!schema) throw new Error('genHandler: cat.schema (schema name) must be injected');
  if (!isSqlIdent(schema)) throw new Error(`invalid schema identifier: ${schema}`);
  if (typeof runtimeImport !== 'string' || !RUNTIME_IMPORT_RE.test(runtimeImport)) throw new Error(`invalid runtimeImport module specifier: ${runtimeImport}`);
  const problems = hreqErrors(h, wl, isObj(perms) ? perms : undefined);
  if (problems.length) throw new Error(`genHandler: invalid hreq — ${problems.join('; ')}`);

  const pg = h.pg;
  const t = wl[pg.table];
  const spec = h.input ?? {};
  // Input values are read with bracket access and a JSON-quoted key: no part of an input name is ever code.
  const inp = (k) => `input[${JSON.stringify(k)}]`;
  // The primary key is a SQL identifier, but in the returned object it is data: a quoted property name and a
  //  bracket read, so a pk that happens to be named like a handler property or a forbidden word is never code.
  const pkOut = `${JSON.stringify(t.pk)}: rows[0]?.[${JSON.stringify(t.pk)}] ?? null`;
  // Rows the host soft-deleted are invisible to every generated read and write (insert aside).
  const live = t.softDeleteCol ? ` AND t.${t.softDeleteCol} IS NOT TRUE` : '';
  const from = `${schema}.${pg.table}`;
  // Tenant isolation for every op comes only from the `me` join derived from the sealed principal id ($1)
  //  (reads: JOIN me, writes: WHERE t.tenant_id=me.tenant_id). tenant_id is never taken from client input.
  let body;

  if (pg.op === 'listScoped') {
    const cols = pg.columns.map((c) => `t.${c}`).join(', ');
    const order = pg.orderBy || pg.columns[0];
    const params = ['uid'];
    const wheres = [];
    for (const f of pg.filters ?? []) {
      if (spec[f.input].required === true) {
        params.push(inp(f.input));
        wheres.push(`t.${f.col} = $${params.length}`);
      } else {
        // An absent optional input means "no filter", not "column = NULL" (which matches nothing).
        //  The comparison comes first on purpose: PostgreSQL types the parameter from the column there, and the
        //  IS NULL test that follows reuses that type.
        params.push(`${inp(f.input)} ?? null`);
        wheres.push(`(t.${f.col} = $${params.length} OR $${params.length} IS NULL)`);
      }
    }
    const conds = [...wheres];
    if (t.softDeleteCol) conds.push(`t.${t.softDeleteCol} IS NOT TRUE`);
    const where = conds.length ? `\nWHERE ${conds.join(' AND ')}` : '';
    const sql =
      `SELECT ${cols}\n` +
      `FROM ${from} t\n` +
      `JOIN ${schema}.app_user me ON me.tenant_id = t.tenant_id AND me.user_id = $1${where}\n` +
      `ORDER BY t.${order}`;
    body = `    const rows = await ctx.db(\`${sql}\`, [${params.join(', ')}]);\n    return rows;`;
  } else if (pg.op === 'getScoped') { // detail — single-row lookup by pk (tenant join)
    const cols = pg.columns.map((c) => `t.${c}`).join(', ');
    const sql =
      `SELECT ${cols}\n` +
      `FROM ${from} t\n` +
      `JOIN ${schema}.app_user me ON me.tenant_id = t.tenant_id AND me.user_id = $1\n` +
      `WHERE t.${t.pk} = $2${live}`;
    body = `    const rows = await ctx.db(\`${sql}\`, [uid, ${inp(pg.key)}]);\n    return rows[0] ?? null;`;
  } else if (pg.op === 'insertScoped') {
    const cols = Object.keys(pg.values);
    const ph = cols.map((_, i) => `$${i + 2}`).join(', ');
    const params = ['uid', ...cols.map((c) => inp(pg.values[c]))];
    const sql =
      `INSERT INTO ${from} (tenant_id, ${cols.join(', ')})\n` +
      `SELECT me.tenant_id, ${ph} FROM ${schema}.app_user me WHERE me.user_id = $1\n` +
      `ON CONFLICT DO NOTHING\n` +
      `RETURNING ${t.pk}`;
    body = `    const rows = await ctx.db(\`${sql}\`, [${params.join(', ')}]);\n` +
           `    return { created: rows.length > 0, ${pkOut} };`;
  } else if (pg.op === 'updateScoped') {
    // UPDATE…FROM: per Postgres rules the SET targets are unqualified (name=$n). Key and tenant guard go in WHERE.
    const setCols = Object.keys(pg.set);
    const params = ['uid'];
    const sets = [];
    for (const c of setCols) { params.push(inp(pg.set[c])); sets.push(`${c} = $${params.length}`); }
    params.push(inp(pg.key)); const keyIdx = params.length;
    const sql =
      `UPDATE ${from} t\n` +
      `SET ${sets.join(', ')}\n` +
      `FROM ${schema}.app_user me\n` +
      `WHERE me.user_id = $1 AND t.tenant_id = me.tenant_id AND t.${t.pk} = $${keyIdx}${live}\n` +
      `RETURNING t.${t.pk}`;
    body = `    const rows = await ctx.db(\`${sql}\`, [${params.join(', ')}]);\n` +
           `    return { updated: rows.length > 0, ${pkOut} };`;
  } else if (pg.op === 'deleteScoped') { // soft (default, sets softDeleteCol=true) | hard (opt-in, DELETE)
    const mode = pg.mode ?? 'soft';
    let sql;
    if (mode === 'hard' && t.hardDelete === true) {
      sql = `DELETE FROM ${from} t\n` +
        `USING ${schema}.app_user me\n` +
        `WHERE me.user_id = $1 AND t.tenant_id = me.tenant_id AND t.${t.pk} = $2\n` +
        `RETURNING t.${t.pk}`;
    } else if (mode === 'soft' && t.softDeleteCol) {
      sql = `UPDATE ${from} t\n` +
        `SET ${t.softDeleteCol} = true\n` +
        `FROM ${schema}.app_user me\n` +
        `WHERE me.user_id = $1 AND t.tenant_id = me.tenant_id AND t.${t.pk} = $2${live}\n` +
        `RETURNING t.${t.pk}`;
    } else {
      throw new Error(`genHandler: delete mode ${mode} is not allowed on ${pg.table}`);
    }
    body = `    const rows = await ctx.db(\`${sql}\`, [uid, ${inp(pg.key)}]);\n` +
           `    return { deleted: rows.length > 0, ${pkOut} };`;
  } else {
    // unreachable after hreqErrors; an unknown op never falls through to a write
    throw new Error(`genHandler: unknown op ${pg.op} (expected one of ${OPS.join('|')})`);
  }

  const lines = [];
  lines.push(`/** generated by @cosmo-loop/action-gate-authoring — do not edit. spec=${h.name} · op=${pg.op} · table=${pg.table} */`);
  lines.push(`import { defineHandler } from '${runtimeImport}';`);
  lines.push('');
  lines.push('export default defineHandler({');
  lines.push(`  name: '${h.name}',`);
  lines.push(`  kind: '${h.kind}',`);
  lines.push(`  permission: '${h.permission}',`);
  // generated commands declare their scope decision explicitly (no silent omission): tenant isolation through the
  //  me.tenant_id join only. The host's scope dimension (casbin scope) is a different axis and is not enforced here.
  if (h.kind === 'command') lines.push(`  scopeExempt: '${pg.op}=tenant-scoped only (joined on me.tenant_id); no host scope dimension',`);
  if (h.desc !== undefined) lines.push(`  desc: ${JSON.stringify(h.desc)},`);
  // always declared, so the core rejects any input field the spec did not name (queries included)
  lines.push(`  input: ${JSON.stringify(spec)},`);
  lines.push('  async run(ctx, input) {');
  // The SQL binds the principal id against an integer app_user.user_id. Coercing silently would map '' or null to 0
  //  and '0x1F' to 31, so only the canonical decimal form of a safe integer is accepted.
  lines.push('    const uid = Number(ctx.user.id);');
  lines.push("    if (!Number.isSafeInteger(uid) || uid < 0 || String(uid) !== String(ctx.user.id)) throw new Error('generated handlers need a principal id that is a decimal integer (app_user.user_id)');");
  lines.push(body);
  lines.push('  },');
  lines.push('});');
  return lines.join('\n') + '\n';
}
