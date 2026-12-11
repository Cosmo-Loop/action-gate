#!/usr/bin/env node
// examples/quickstart — the README's "Use it in your application" code as one file that runs as it stands: no API key
// (a scripted model stands in for a real one) and no database (an array stands in for the orders table).
// It shows what the package does for an application: a read runs by itself and the answer is checked against what came
// back; a change stops until a person has confirmed it and is judged again when it runs; what this user may not do is
// refused. It also shows the one thing the package leaves to the application: making a confirmation usable once.
//   usage, in a clone after `npm ci && npm run build`:  node examples/quickstart/quickstart.mjs
import { defineHandler, HandlerRegistry, runAgent, runHandler, scriptedModel } from '@cosmo-loop/action-gate';

// ── what stands in for your application: a table, an audit sink, and who may do what where ──────────────────────────
const orders = [{ id: 'SO-1042', site: 'A', status: 'OPEN', qty: 10 }, { id: 'SO-2001', site: 'B', status: 'OPEN', qty: 5 }];
const pool = {
  async query(sql, [a, b]) {
    if (sql.startsWith('SELECT')) return { rows: orders.filter((o) => o.site === a).map(({ id, status, qty }) => ({ id, status, qty })) };
    const order = orders.find((o) => o.id === a && o.site === b && o.status === 'OPEN');
    if (order) order.status = 'CANCELLED';
    return { rows: order ? [{ id: order.id, status: order.status }] : [] };
  },
};
const auditLog = [];
const grants = { alice: { ORDER_READ: ['A'], ORDER_CANCEL: ['A'] }, bob: { ORDER_READ: ['A'] } };
const mayAct = (userId, permission, site) => grants[userId]?.[permission]?.includes(site) === true;
const principalOf = (id) => ({ id, ip: '127.0.0.1', perms: Object.keys(grants[id]) }); // in an application: from your authentication

// ── 1. the catalogue: every action the copilot may propose, with its permission, scope and input ───────────────────
const catalog = new HandlerRegistry();
catalog.register(defineHandler({
  name: 'Order.list', kind: 'query', permission: 'ORDER_READ',
  scope: { type: 'SITE', field: 'site' },
  input: { site: { type: 'string', required: true } },
  run: (ctx, { site }) => ctx.db('SELECT id, status, qty FROM orders WHERE site = $1', [site]),
}));
catalog.register(defineHandler({
  name: 'Order.cancel', kind: 'command', permission: 'ORDER_CANCEL',
  scope: { type: 'SITE', field: 'site' },
  input: { id: { type: 'string', required: true }, site: { type: 'string', required: true } },
  run: (ctx, { id, site }) => ctx.db("UPDATE orders SET status = 'CANCELLED' WHERE id = $1 AND site = $2 RETURNING id, status", [id, site]),
}));

// ── 2. what the host supplies: its database, its audit sink and its decision function ──────────────────────────────
const deps = {
  db: (sql, params) => pool.query(sql, params).then((r) => r.rows),
  audit: (entry) => { auditLog.push(entry); },
  scopeEnforce: async (userId, site, permission) => mayAct(userId, permission, site), // only exactly `true` allows
};

let pass = 0, total = 0;
const check = (label, ok) => { total++; if (ok) pass++; console.log(`   ${ok ? '✓' : '✗'} ${label}`); };
const proposed = (out) => out.trace.map((s) => s.proposal?.action).filter(Boolean);
const cancel = () => scriptedModel([{ answerClaims: [], proposedAction: { name: 'Order.cancel', input: { id: 'SO-1042', site: 'A' } } }, { answerClaims: [] }]);

// ── 3. a read: the model proposes a query, the gate allows it, it runs, and the answer is checked ──────────────────
console.log('\n1. bob asks for the orders of site A — a read runs by itself, and each sentence is checked against the rows');
{
  const model = scriptedModel([
    { answerClaims: [], proposedAction: { name: 'Order.list', input: { site: 'A' } } },
    { answerClaims: [{ text: 'SO-1042 is OPEN with qty 10.', cites: ['obs:1'] }, { text: 'SO-1042 is OPEN with qty 99.', cites: ['obs:1'] }] },
  ]);
  const out = await runAgent({ request: 'List the orders of site A' }, principalOf('bob'), { model, deps, catalog });
  console.log(`   answer   ${(out.answer ?? []).map((a) => `"${a.text}"`).join(' ') || '(none)'}`);
  console.log(`   dropped  ${out.droppedClaims.map((d) => `"${d.text}" — ${d.code}`).join(' ') || '(none)'}`);
  check('the true sentence is kept, the one with a number the rows do not hold is dropped', out.status === 'answered' && out.answer?.length === 1 && out.droppedClaims.length === 1);
}

// ── 4. a change: it stops at 'needs-confirm'; runHandler judges it again and executes it ───────────────────────────
console.log('\n2. alice asks to cancel SO-1042 — a change does not run in the turn; it waits for a person');
let card;
{
  const alice = principalOf('alice');
  const out = await runAgent({ request: 'Cancel order SO-1042 at site A' }, alice, { model: cancel(), deps, catalog });
  card = out.pendingAction;
  console.log(`   status   ${out.status} · pending ${card?.name} ${JSON.stringify(card?.input)}`);
  check("status is 'needs-confirm', the order is still OPEN and nothing is in the audit log", out.status === 'needs-confirm' && orders[0].status === 'OPEN' && auditLog.length === 0);
  const result = await runHandler(catalog.get(card.name), card.input, alice, deps); // after the person said yes
  console.log(`   confirm  ${JSON.stringify(result)}`);
  check('after the confirmation it ran once: the order is CANCELLED and the audit log has one entry', result.success === true && orders[0].status === 'CANCELLED' && auditLog.length === 1);
}

// ── 5. a refusal: the same request from a user who does not hold the permission ────────────────────────────────────
console.log('\n3. bob asks for the same cancellation — he may read site A, not cancel there');
{
  orders[0].status = 'OPEN';
  const bob = principalOf('bob');
  const out = await runAgent({ request: 'Cancel order SO-1042 at site A' }, bob, { model: cancel(), deps, catalog });
  const action = proposed(out)[0];
  console.log(`   gate     ${action?.rejected ? 'refused — ' + action.reason : 'allowed'}`);
  check('the proposal is refused, nothing waits for a confirmation, the order is still OPEN', action?.rejected === true && !out.pendingAction && orders[0].status === 'OPEN');
  const direct = await runHandler(catalog.get(card.name), card.input, bob, deps); // someone else's confirmed input, replayed
  console.log(`   direct   ${JSON.stringify(direct)}`);
  check('calling runHandler directly is judged too: refused, and the order is still OPEN', direct.success === false && orders[0].status === 'OPEN');
  console.log(`   audit    ${auditLog.length} entries so far: ${auditLog.map((e) => `${e.name} by ${e.user} ${e.ok ? 'ran' : 'refused (' + e.code + ')'}`).join(' · ')}`);
}

// ── 6. what is left to you: runHandler executes whatever it is given and allowed, each time it is called ───────────
console.log('\n4. what the package does not do — it does not remember that a confirmation was already used');
{
  const again = await runHandler(catalog.get(card.name), card.input, principalOf('alice'), deps);
  console.log(`   again    ${JSON.stringify(again)}`);
  check('the same confirmed input runs a second time: binding a confirmation to one proposal is the host\'s job', again.success === true && orders[0].status === 'CANCELLED');
  console.log('   The reference host does that binding (a one-time proposal id, 409 on reuse): docs/WRITING_A_HOST.md');
}

console.log(`\n${pass}/${total} PASS\n`);
process.exit(pass === total ? 0 : 1);
