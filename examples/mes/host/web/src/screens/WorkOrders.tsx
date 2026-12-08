import { useEffect, useState } from 'react';
import { api, errText, type Me, type WorkOrder, type ExecOut } from '../lib/api';
import { useT, useUI } from '../lib/i18n';
import { Badge, Btn, Card, Field, inputCls, statusTone } from '../components/ui';

/** PRD-010 · Work orders. Every button goes through /api/execute — the same executor, the same record as the copilot's confirmation. */
export function WorkOrders({ me, tick, onChanged }: { me: Me; tick: number; onChanged: () => void }) {
  const t = useT(); const ui = useUI();
  const lines = me.lines.includes('*') ? ['L1', 'L2', 'L3'] : me.lines;
  const [line, setLine] = useState(lines[0]); const [date, setDate] = useState(me.today);
  const [rows, setRows] = useState<WorkOrder[]>([]); const [sel, setSel] = useState<WorkOrder | null>(null);
  const [form, setForm] = useState<{ action: string; reason: string; qty: string } | null>(null); const [out, setOut] = useState<ExecOut | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.workOrders(line, date, date).then((r) => { setRows(r); setErr(null); setSel((s) => (s ? r.find((x) => x.wo === s.wo) ?? null : null)); }).catch((e) => { setRows([]); setErr(errText(e)); }); }, [line, date, tick]);
  const run = async (action: string) => {
    if (!sel) return;
    const input: Record<string, unknown> = { wo: sel.wo, line: sel.line };
    if (action === 'Wo.adjustQty') input.qty = Number(form?.qty); if (action !== 'Wo.release') input.reason = form?.reason ?? '';
    const r = await api.execute(action, input); setOut(r); setForm(null); if (r.success) onChanged();
  };
  return (
    <>
      <Card title={`PRD-010 · ${t('screen', 'PRD-010')}`} right={<div className="flex gap-2">
        <select aria-label="line" value={line} onChange={(e) => setLine(e.target.value)} className={inputCls + ' w-20'}>{lines.map((l) => <option key={l}>{l}</option>)}</select>
        <input aria-label="plan date" type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls + ' w-40'} /></div>}>
        {err && <div role="alert" className="mb-2 rounded-md border border-refuse-line bg-refuse-wash text-refuse-text px-3 py-2 text-[12px]">{err}</div>}
        <table className="w-full"><thead><tr><th>{t('entity', 'work_order')}</th><th>line</th><th>product</th><th>status</th><th className="text-right">plan qty</th><th>plan date</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.wo} tabIndex={0} role="button" aria-selected={sel?.wo === r.wo} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { setSel(r); setForm(null); setOut(null); } }} onClick={() => { setSel(r); setForm(null); setOut(null); }} className={`cursor-pointer hover:bg-raised ${sel?.wo === r.wo ? 'selected' : ''}`}><td className="mono">{r.wo}</td><td>{r.line}</td><td>{r.product}</td><td><Badge tone={statusTone(r.status)}>{t('status', r.status)}</Badge></td><td className="text-right mono">{r.planQty}</td><td className="mono">{r.planDate}</td></tr>)}
            {rows.length === 0 && <tr><td colSpan={6} className="text-muted">—</td></tr>}</tbody></table>
      </Card>
      <Card title={sel ? `${sel.wo} · ${t('status', sel.status)}` : ui('selectRow')}>
        {sel && !form && <div className="flex gap-2 flex-wrap">
          <Btn small onClick={() => run('Wo.release')} disabled={sel.status !== 'PLANNED'}>{ui('release')}</Btn>
          <Btn small tone="ghost" onClick={() => setForm({ action: 'Wo.hold', reason: '', qty: '' })} disabled={!['RELEASED', 'IN_PROGRESS'].includes(sel.status)}>{ui('hold')}</Btn>
          <Btn small tone="ghost" onClick={() => setForm({ action: 'Wo.adjustQty', reason: '', qty: String(sel.planQty) })}>{ui('adjust')}</Btn>
          <Btn small tone="deny" onClick={() => setForm({ action: 'Wo.cancel', reason: '', qty: '' })} disabled={!['RELEASED', 'IN_PROGRESS'].includes(sel.status)}>{ui('cancel')}</Btn>
          <span className="text-[11px] text-dim self-center">buttons call /api/execute — the gate sees them like any proposal</span>
        </div>}
        {sel && form && <div className="flex gap-3 items-end flex-wrap">
          <span className="mono text-[12px]">{form.action}</span>
          {form.action === 'Wo.adjustQty' && <Field label={ui('qty')}><input className={inputCls + ' w-28'} value={form.qty} onChange={(e) => setForm({ ...form, qty: e.target.value })} /></Field>}
          <Field label={ui('reason')}><input className={inputCls + ' w-64'} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></Field>
          <Btn small onClick={() => run(form.action)}>{ui('run')}</Btn><Btn small tone="ghost" onClick={() => setForm(null)}>{ui('close')}</Btn>
        </div>}
        {out && <div className={`mt-2 rounded-md px-3 py-2 text-[12px] ${out.success ? 'border border-line bg-raised text-ink' : out.unknown ? 'border border-person-line bg-person-wash text-person-text' : 'border border-refuse-line bg-refuse-wash text-refuse-text'}`}>{out.success ? <>executed · lineage #{out.lineageId} · <span className="mono">{JSON.stringify(out.data)}</span></> : <>{out.code}: {out.error} · lineage #{out.lineageId}</>}</div>}
      </Card>
    </>
  );
}
