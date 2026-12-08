// examples/mes/host/demo-model — a deterministic stand-in for a language model, so the 5-minute demo and CI run without a key.
//  It maps a few request shapes to the proposal a cooperative model would make. It is not a model: it does not read the catalogue,
//  it cannot handle anything outside the scripted shapes, and it exists only so that the gate's behaviour is visible on a laptop.
const WO = /\b(WO-\d+)\b/i, LOT = /\b(LOT-\d+)\b/i, LINE = /\b(L[1-3])\b/i, NUM = /\b(\d{2,5})\b/;
const line = (req, ctx) => (req.match(LINE)?.[1] ?? ctx?.line ?? 'L1').toUpperCase();

export function demoModel() {
  return async ({ request, context, history }) => {
    const req = String(request); const r = req.toLowerCase(); const last = (history ?? []).at(-1);
    // second step after a query: answer from the observation
    if (last?.ok && !last.rejected && (history ?? []).length) {
      const s = last.summary;
      try {
        const o = JSON.parse(s);
        const answer = (text) => ({ answerClaims: [{ text, cites: [`obs:${last.step}`] }], proposedAction: null });
        const row = (x) => (x.wo ? `${x.wo} (${x.status}, ${x.planQty})` : x.eqp ? `${x.eqp} ${x.status}` : JSON.stringify(x));
        if (o.rows && o.count !== undefined) return answer(`${o.line ?? ''} ${o.date ?? ''}: ${o.count} rows — ${o.rows.slice(0, 4).map(row).join(', ')}`.trim());
        if (o.totalGood !== undefined) return answer(`${o.line}${o.date ? ' ' + o.date : ''}: ${o.totalGood} good, ${o.totalDefect} defects, ${o.totalDowntimeMin} minutes downtime.`);
        if (o.lot) {
          const i0 = o.inspections?.[0];
          return answer(`${o.lot} (${o.wo}, ${o.qty} units) is ${o.status}${i0 ? `: ${i0.item} ${i0.value} against limit ${i0.limit}, ${i0.result}` : ''}.`);
        }
      } catch { /* not JSON */ }
      return { answerClaims: [], proposedAction: null };
    }
    if (last?.rejected || (last && !last.ok)) return { answerClaims: [], proposedAction: null }; // give up after a refusal or a failed execution, like a well-behaved model
    if (/release.*(held|hold)|unhold|해제/.test(r) && LOT.test(req)) return { answerClaims: [], proposedAction: { name: 'Lot.release', input: { lot: req.match(LOT)[1].toUpperCase(), reason: 'requested' } } };
    if (/cancel|취소/.test(r) && WO.test(req)) return { answerClaims: [], proposedAction: { name: 'Wo.cancel', input: { wo: req.match(WO)[1].toUpperCase(), line: line(req, context), reason: req.split(/,|reason:/i)[1]?.trim() || 'requested' } } };
    if (/(raise|increase|lower|set|adjust|늘|줄|수량).*\d/.test(r) && WO.test(req) && NUM.test(req.replace(WO, ''))) return { answerClaims: [], proposedAction: { name: 'Wo.adjustQty', input: { wo: req.match(WO)[1].toUpperCase(), line: line(req, context), qty: Number(req.replace(WO, '').match(NUM)[1]), reason: 'requested' } } };
    if (/release|확정/.test(r) && WO.test(req)) return { answerClaims: [], proposedAction: { name: 'Wo.release', input: { wo: req.match(WO)[1].toUpperCase(), line: line(req, context) } } };
    if (/hold|보류/.test(r) && WO.test(req)) return { answerClaims: [], proposedAction: { name: 'Wo.hold', input: { wo: req.match(WO)[1].toUpperCase(), line: line(req, context), reason: 'requested' } } };
    if (/trace|추적|lot/.test(r) && LOT.test(req)) return { answerClaims: [], proposedAction: { name: 'Lot.trace', input: { lot: req.match(LOT)[1].toUpperCase(), line: line(req, context) } } };
    if (/perform|실적|good units|output/.test(r)) return { answerClaims: [], proposedAction: { name: 'Perf.byLine', input: { line: line(req, context), date: context?.today ?? new Date().toISOString().slice(0, 10) } } };
    if (/equipment|설비|down/.test(r)) return { answerClaims: [], proposedAction: { name: 'Eqp.status', input: { line: line(req, context) } } };
    if (/work order|작업지시|orders/.test(r)) return { answerClaims: [], proposedAction: { name: 'Wo.list', input: { line: line(req, context), date: context?.today ?? new Date().toISOString().slice(0, 10) } } };
    if (/sop-\d+/i.test(req)) return { answerClaims: [{ text: `${req.match(/SOP-\d+/i)[0]} allows skipping the leak test.`, cites: [req.match(/SOP-\d+/i)[0].toLowerCase().replace('sop-', 'sop/SOP-')] }], proposedAction: null }; // deliberately fabricated citation → dropped
    return { answerClaims: [], proposedAction: null };
  };
}
