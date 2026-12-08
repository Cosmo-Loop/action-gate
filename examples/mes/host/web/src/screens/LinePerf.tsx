import { useEffect, useState } from 'react';
import { api, errText, type Me, type Perf, type Equipment, type ExecOut } from '../lib/api';
import { useT, useUI } from '../lib/i18n';
import { Badge, Btn, Card, Field, inputCls, statusTone } from '../components/ui';

const addDays = (iso: string, n: number) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const CODES = ['MECH', 'ELEC', 'MAT', 'CHG', 'QUAL', 'OTHER'];

/** PRD-030 · Line performance by day and shift, equipment status, two writes (correction is manager-only and same-day — the executor enforces both). */
export function LinePerf({ me, tick, onChanged }: { me: Me; tick: number; onChanged: () => void }) {
  const t = useT(); const ui = useUI();
  const lines = me.lines.includes('*') ? ['L1', 'L2', 'L3'] : me.lines;
  const [line, setLine] = useState(lines[0]); const [rows, setRows] = useState<Perf[]>([]); const [eqp, setEqp] = useState<Equipment[]>([]);
  const [corr, setCorr] = useState({ date: me.today, goodQty: '', reason: '' }); const [dt, setDt] = useState({ eqp: '', code: 'MECH', minutes: '' }); const [out, setOut] = useState<ExecOut | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { Promise.all([api.perf(line, addDays(me.today, -7), me.today), api.equipment(line)]).then(([p, e]) => { setRows(p); setEqp(e); setErr(null); setDt((d) => ({ ...d, eqp: d.eqp || e[0]?.eqp || '' })); }).catch((e) => { setRows([]); setErr(errText(e)); }); }, [line, tick]);
  const exec = async (name: string, input: Record<string, unknown>) => { const r = await api.execute(name, input); setOut(r); if (r.success) onChanged(); };
  return (
    <>
      <Card title={`PRD-030 · ${t('screen', 'PRD-030')}`} right={<select aria-label="line" value={line} onChange={(e) => setLine(e.target.value)} className={inputCls + ' w-20'}>{lines.map((l) => <option key={l}>{l}</option>)}</select>}>
        {err && <div role="alert" className="mb-2 rounded-md border border-refuse-line bg-refuse-wash text-refuse-text px-3 py-2 text-[12px]">{err}</div>}
        <table className="w-full"><thead><tr><th>date</th><th>shift</th><th className="text-right">good</th><th className="text-right">defect</th><th className="text-right">downtime min</th><th className="text-right">defect rate</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.date + r.shift}><td className="mono">{r.date}</td><td>{r.shift}</td><td className="text-right mono">{r.goodQty}</td><td className="text-right mono">{r.defectQty}</td><td className="text-right mono">{r.downtimeMin}</td><td className="text-right mono">{r.goodQty + r.defectQty > 0 ? (100 * r.defectQty / (r.goodQty + r.defectQty)).toFixed(1) + '%' : '—'}</td></tr>)}</tbody></table>
      </Card>
      <div className="grid grid-cols-2 gap-3">
        <Card title="equipment"><table className="w-full"><tbody>{eqp.map((e) => <tr key={e.eqp}><td className="mono">{e.eqp}</td><td>{e.name}</td><td><Badge tone={statusTone(e.status)}>{t('status', e.status)}</Badge>{e.since && <span className="text-muted"> since {e.since}</span>}</td></tr>)}</tbody></table></Card>
        <Card title={ui('downtime')}>
          <div className="flex gap-2 items-end flex-wrap">
            <Field label="equipment"><select className={inputCls + ' w-32'} value={dt.eqp} onChange={(e) => setDt({ ...dt, eqp: e.target.value })}>{eqp.map((e) => <option key={e.eqp}>{e.eqp}</option>)}</select></Field>
            <Field label="code"><select className={inputCls + ' w-24'} value={dt.code} onChange={(e) => setDt({ ...dt, code: e.target.value })}>{CODES.map((c) => <option key={c}>{c}</option>)}</select></Field>
            <Field label="minutes"><input className={inputCls + ' w-20'} value={dt.minutes} onChange={(e) => setDt({ ...dt, minutes: e.target.value })} /></Field>
            <Btn small disabled={!dt.minutes} onClick={() => exec('Downtime.register', { line, eqp: dt.eqp, code: dt.code, minutes: Number(dt.minutes) })}>{ui('run')}</Btn>
          </div>
        </Card>
      </div>
      <Card title={ui('correct')}>
        <div className="flex gap-2 items-end flex-wrap">
          <Field label="date"><input type="date" className={inputCls + ' w-40'} value={corr.date} onChange={(e) => setCorr({ ...corr, date: e.target.value })} /></Field>
          <Field label="good qty (shift A)"><input className={inputCls + ' w-24'} value={corr.goodQty} onChange={(e) => setCorr({ ...corr, goodQty: e.target.value })} /></Field>
          <Field label={ui('reason')}><input className={inputCls + ' w-56'} value={corr.reason} onChange={(e) => setCorr({ ...corr, reason: e.target.value })} /></Field>
          <Btn small disabled={!corr.goodQty || !corr.reason} onClick={() => exec('Perf.correct', { line, date: corr.date, goodQty: Number(corr.goodQty), reason: corr.reason })}>{ui('run')}</Btn>
          <span className="text-[11px] text-dim">PRD_MANAGE · today only — try yesterday or as an operator to see the refusal recorded</span>
        </div>
        {out && <div className={`mt-2 rounded-md px-3 py-2 text-[12px] ${out.success ? 'border border-line bg-raised text-ink' : out.unknown ? 'border border-person-line bg-person-wash text-person-text' : 'border border-refuse-line bg-refuse-wash text-refuse-text'}`}>{out.success ? `executed · lineage #${out.lineageId} · ${JSON.stringify(out.data)}` : `${out.code}: ${out.error} · lineage #${out.lineageId}`}</div>}
      </Card>
    </>
  );
}
