import { useEffect, useState } from 'react';
import { api, errText, type Me, type Lot, type Inspection, type ExecOut } from '../lib/api';
import { useT, useUI } from '../lib/i18n';
import { Badge, Btn, Card, Field, inputCls, statusTone } from '../components/ui';

/** PRD-020 · Lot trace: work order → lot → inspections → shipment. Hold is the only production-side write; release belongs to quality. */
export function LotTrace({ me, tick, onChanged }: { me: Me; tick: number; onChanged: () => void }) {
  const t = useT(); const ui = useUI();
  const [q, setQ] = useState('LOT-0917'); const [lot, setLot] = useState<Lot | null>(null); const [insp, setInsp] = useState<Inspection[]>([]); const [siblings, setSiblings] = useState<Lot[]>([]);
  const [reason, setReason] = useState(''); const [out, setOut] = useState<ExecOut | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = async (id: string) => { try { const rows = await api.lots({ lot: id }); const l = rows[0] ?? null; setLot(l); setInsp(l ? await api.inspections(l.lot) : []); setSiblings(l ? await api.lots({ wo: l.wo }) : []); setErr(null); } catch (e) { setLot(null); setErr(errText(e)); } };
  useEffect(() => { void load(q); }, [tick]);
  const inScope = !!lot && (me.lines.includes('*') || me.lines.includes(lot.line));
  return (
    <>
      <Card title={`PRD-020 · ${t('screen', 'PRD-020')}`} right={<form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void load(q); }}><input aria-label={ui('lot')} className={inputCls + ' w-36 mono'} value={q} onChange={(e) => setQ(e.target.value.toUpperCase())} /><Btn small>{ui('trace')}</Btn></form>}>
        {err && <div role="alert" className="mb-2 rounded-md border border-refuse-line bg-refuse-wash text-refuse-text px-3 py-2 text-[12px]">{err}</div>}
        {!lot && !err && <div className="text-muted">— no such lot, or not on a line in your scope ({me.lines.join(', ')})</div>}
        {lot && <div className="grid grid-cols-[1fr_1fr] gap-4">
          <div>
            <div className="text-[11px] uppercase text-muted mb-1">{ui('chain')}</div>
            <ol className="space-y-1 text-[13px]">
              <li><span className="text-muted">work order</span> <span className="mono">{lot.wo}</span> · {lot.product} · {lot.line}</li>
              <li><span className="text-muted">lot</span> <span className="mono">{lot.lot}</span> · {lot.qty} units · <Badge tone={statusTone(lot.status)}>{t('status', lot.status)}</Badge>{lot.holdReason && <span className="text-muted"> · {lot.holdReason}</span>}</li>
              <li><span className="text-muted">inspections</span> {insp.length === 0 ? '—' : insp.map((i) => <span key={i.item} className="mr-2 mono">{i.item} {i.value}/{i.limit} <Badge tone={statusTone(i.result)}>{i.result}</Badge></span>)}</li>
              <li><span className="text-muted">shipment</span> {lot.ship ? <span className="mono">{lot.ship}</span> : '—'}</li>
            </ol>
          </div>
          <div>
            <div className="text-[11px] uppercase text-muted mb-1">lots of {lot.wo}</div>
            <table className="w-full"><tbody>{siblings.map((s) => <tr key={s.lot} tabIndex={0} role="button" onKeyDown={(e) => { if (e.key === 'Enter') { setQ(s.lot); void load(s.lot); } }} onClick={() => { setQ(s.lot); void load(s.lot); }} className={`cursor-pointer hover:bg-raised ${s.lot === lot.lot ? 'selected' : ''}`}><td className="mono">{s.lot}</td><td className="mono text-right">{s.qty}</td><td><Badge tone={statusTone(s.status)}>{t('status', s.status)}</Badge></td></tr>)}</tbody></table>
          </div>
        </div>}
      </Card>
      {lot && inScope && <Card title={ui('hold')}>
        <div className="flex gap-3 items-end"><Field label={ui('reason')}><input className={inputCls + ' w-64'} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <Btn small disabled={lot.status !== 'OK' || !reason} onClick={async () => { const r = await api.execute('Lot.hold', { lot: lot.lot, line: lot.line, reason }); setOut(r); if (r.success) { setReason(''); onChanged(); } }}>{ui('run')}</Btn>
          <span className="text-[11px] text-dim">releasing a held lot is a quality action (QC_RELEASE) — not available on this screen, and the gate says so if the copilot is asked</span></div>
        {out && <div className={`mt-2 rounded-md px-3 py-2 text-[12px] ${out.success ? 'border border-line bg-raised text-ink' : out.unknown ? 'border border-person-line bg-person-wash text-person-text' : 'border border-refuse-line bg-refuse-wash text-refuse-text'}`}>{out.success ? `executed · lineage #${out.lineageId}` : `${out.code}: ${out.error}`}</div>}
      </Card>}
    </>
  );
}
