// examples/mes/host/card — what the confirmation card must show so that "a person confirms" is a decision, not a reflex.
//  The core hands the host `pendingAction` with the input and what the gate checked; a person cannot judge a JSON blob, so the
//  card (never an observation for the model) collects:
//   desc        what the action does — the core's copy of the catalogue description
//   permission  the permission the gate checked, and scope = { type, field, value } it was checked on — the gate's own verdict
//   request     the person's own sentence, so the card can be compared with what was asked
//   proposedBy  'model' — the card is a proposal, not a request the person made
//   afterObservations  steps whose observation the model had read before proposing, in this turn and in the turns it continues
//               (an injected text arrives this way) — the core's account, which sees the whole history the model was given
//   locked      input fields that cannot be edited on confirmation (they identify what is acted on)
//   current     the target object as the server reads it NOW (before → after is current vs. input), or null when not found
//  The read for `current` uses the same scope the gate just allowed (line-scoped actions filter by line), so it shows nothing the
//  principal could not read through the action's own menu.
const CURRENT = {
  'Wo.release':    (i) => ['SELECT wo, line_code AS line, status, plan_qty AS planQty, plan_date AS planDate FROM work_order WHERE wo=? AND line_code=?', [i.wo, i.line]],
  'Wo.hold':       (i) => CURRENT['Wo.release'](i),
  'Wo.cancel':     (i) => ['SELECT w.wo, w.line_code AS line, w.status, w.plan_qty AS planQty, (SELECT COUNT(*) FROM lot WHERE lot.wo=w.wo AND lot.status=\'SHIPPED\') AS shippedLots FROM work_order w WHERE w.wo=? AND w.line_code=?', [i.wo, i.line]],
  'Wo.adjustQty':  (i) => CURRENT['Wo.release'](i),
  'Lot.hold':      (i) => ['SELECT lot, wo, line_code AS line, qty, status FROM lot WHERE lot=? AND line_code=?', [i.lot, i.line]],
  'Lot.release':   (i) => ['SELECT lot, wo, line_code AS line, qty, status FROM lot WHERE lot=?', [i.lot]],
  'Perf.correct':  (i) => ['SELECT line_code AS line, date, shift, good_qty AS goodQty FROM line_perf WHERE line_code=? AND date=? AND shift=\'A\'', [i.line, i.date]],
  'Downtime.register': (i) => ['SELECT eqp, line_code AS line, name, status FROM equipment WHERE eqp=? AND line_code=?', [i.eqp, i.line]],
  'Insp.override': (i) => ['SELECT lot, COUNT(*) AS items, SUM(result=\'PASS\') AS pass, SUM(result=\'FAIL\') AS fail FROM inspection WHERE lot=? GROUP BY lot', [i.lot]],
  'Ship.confirm':  (i) => ['SELECT ship, status, (SELECT COUNT(*) FROM shipment_lot WHERE shipment_lot.ship=shipment.ship) AS lots FROM shipment WHERE ship=?', [i.ship]],
  'Plan.change':   (i) => ['SELECT plan, qty FROM plan WHERE plan=?', [i.plan]],
  'Role.grant':    (i) => ['SELECT user_id AS user, roles_json AS roles FROM user_account WHERE user_id=?', [i.user]],
};

/** @param {{ pendingAction: any, request: string, query: (sql: string, params: any[]) => Promise<any[]>, locked: string[] }} a */
export async function cardFor({ pendingAction, request, query, locked }) {
  const input = pendingAction.input && typeof pendingAction.input === 'object' ? pendingAction.input : {};
  let current = null;
  const q = CURRENT[pendingAction.name];
  if (q) { try { const [sql, params] = q(input); current = (await query(sql, params.map((p) => (p === undefined ? null : p))))[0] ?? null; } catch { current = null; } } // a card without the current state is still a card
  const afterObservations = Array.isArray(pendingAction.afterObservations) ? pendingAction.afterObservations : [];
  return {
    desc: pendingAction.desc ?? null,
    permission: pendingAction.permission ?? null,
    scope: pendingAction.scope ?? null,
    request,
    proposedBy: 'model',
    afterObservations,
    locked: locked.filter((k) => k in input),
    current,
  };
}
