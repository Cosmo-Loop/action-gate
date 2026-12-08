import { Fragment, useEffect, useState } from 'react';
import { api, errText, openedRecord, type LineageRow, type Decision, type Simulation } from '../lib/api';
import { useUI } from '../lib/i18n';
import { Badge, Btn, Card, inputCls, statusTone } from '../components/ui';

/** SYS-900 · Records: the lineage chain for every proposal and direct execution, the decisions behind them, and re-judgement as another role. */
export function Records({ tick }: { tick: number }) {
  const ui = useUI();
  const [rows, setRows] = useState<LineageRow[]>([]); const [decisions, setDecisions] = useState<Decision[]>([]); const [open, setOpen] = useState<number | null>(null);
  const [as, setAs] = useState({ roles: 'LINE_MANAGER', lines: '*' }); const [sim, setSim] = useState<Simulation | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // an opened row shows the record as stored (the listing is cut to the record's bound); until it arrives, the listing's row
  const [full, setFull] = useState<LineageRow | null>(null);
  useEffect(() => { setFull(null); const row = rows.find((r) => r.id === open); if (row) openedRecord(row).then(setFull).catch((e) => setErr(errText(e))); }, [open, rows]);
  useEffect(() => { Promise.all([api.records(100), api.decisions(100)]).then(([r, d]) => { setRows(r); setDecisions(d); setErr(null); }).catch((e) => setErr(errText(e))); }, [tick]);
  return (
    <>
      <Card title={`SYS-900 · ${ui('records')} · ${ui('chain')}`}>
        {err && <div role="alert" className="mb-2 rounded-md border border-refuse-line bg-refuse-wash text-refuse-text px-3 py-2 text-[12px]">{err}</div>}
        <table className="w-full"><thead><tr><th>#</th><th>who</th><th>request</th><th>action</th><th>{ui('decision')}</th><th>status</th><th>result</th></tr></thead>
          <tbody>{rows.map((r) => { const f = full?.id === r.id ? full : r; return <Fragment key={r.id}>
            <tr tabIndex={0} role="button" aria-expanded={open === r.id} onKeyDown={(e) => { if (e.key === 'Enter') setOpen(open === r.id ? null : r.id); }} onClick={() => setOpen(open === r.id ? null : r.id)} className="cursor-pointer hover:bg-raised">
              <td className="mono">{r.id}</td><td>{r.principal}</td><td className="max-w-[260px] truncate" title={r.request ?? ''}>{r.request ?? '—'}</td><td className="mono">{r.action ?? '—'}</td>
              <td>{r.decision_verdict ? <Badge tone={statusTone(r.decision_verdict)} title={r.decision_reason ?? ''}>{r.decision_verdict}{r.decision_scope ? ` @${r.decision_scope}` : ''}</Badge> : <span className="text-dim">—</span>}</td>
              <td><Badge tone={statusTone(r.status)}>{r.status}</Badge>{r.edited ? <> <Badge tone="person" title="the person changed the proposed input before confirming">edited</Badge></> : null}{r.client_history ? <> <Badge tone="person" title="this turn was grounded on observations a client supplied">client history</Badge></> : null}{r.guard_level ? <> <Badge tone="person" title="the input guard's level on this proposal (shown on the card, or the reason it was refused)">guard {r.guard_level}</Badge></> : null}</td><td className="max-w-[320px] break-words mono text-[11px]">{r.exec_summary ?? ''}</td>
            </tr>
            {open === r.id && <tr><td colSpan={7} className="bg-paper text-[12px]">
              <div className="grid grid-cols-[120px_1fr] gap-x-3 gap-y-1">
                <span className="text-muted">request</span><span className="break-words">{f.request ?? '—'}</span>
                <span className="text-muted">request id</span><span className="mono">{r.request_id}</span>
                <span className="text-muted">decision</span><span>{r.decision_id ? `#${r.decision_id} ${r.decision_verdict} — ${r.decision_reason ?? 'allowed'} (perm ${r.decision_perm ?? '—'}, scope ${r.decision_scope ?? '—'})` : '—'}</span>
                <span className="text-muted">proposal id</span><span className="mono">{r.proposal_id ?? '— (direct execution from a screen)'}</span>
                <span className="text-muted">{r.edited ? 'confirmed input' : 'input'}</span><span className="mono break-all">{f.input_json}</span>
                {r.edited ? <><span className="text-muted">proposed input</span><span className="mono break-all">{f.proposed_json}</span></> : null}
                <span className="text-muted">proposed</span><span>{r.proposed_at ?? '—'}</span>
                <span className="text-muted">confirmed</span><span>{r.confirm_at ? `${r.confirm_at} by ${r.confirm_by}` : '—'}</span>
                <span className="text-muted">executed</span><span>{r.exec_at ? `${r.exec_at} · ${r.exec_ok ? 'ok' : 'failed'}` : '—'}</span>
              </div></td></tr>}
          </Fragment>; })}</tbody></table>
      </Card>
      <div className="grid grid-cols-2 gap-3">
        <Card title="decisions (gate and executor)">
          <table className="w-full"><thead><tr><th>#</th><th>who</th><th>permission / action</th><th>scope</th><th>verdict</th><th>source · reason</th></tr></thead><tbody>{decisions.slice(0, 30).map((d) => <tr key={d.id}><td className="mono">{d.id}</td><td>{d.principal}</td><td className="mono">{d.perm ?? d.action}{d.perm && d.action !== d.perm ? <span className="text-muted"> · {d.action}</span> : ''}</td><td>{d.scope ?? ''}</td><td><Badge tone={statusTone(d.verdict)}>{d.verdict}</Badge></td><td className="text-muted text-[11px] max-w-[260px] break-words">{d.source}{d.reason ? ` · ${d.reason}` : ''}</td></tr>)}</tbody></table>
        </Card>
        <Card title={ui('simulate')}>
          <div className="flex gap-2 items-end">
            <label className="text-[12px] text-muted">roles<input aria-label="roles" className={inputCls + ' w-40'} value={as.roles} onChange={(e) => setAs({ ...as, roles: e.target.value })} /></label>
            <label className="text-[12px] text-muted">lines<input aria-label="lines" className={inputCls + ' w-24'} value={as.lines} onChange={(e) => setAs({ ...as, lines: e.target.value })} /></label>
            <Btn small onClick={async () => setSim(await api.simulate({ roles: as.roles.split(',').map((s) => s.trim()).filter(Boolean), lines: as.lines.split(',').map((s) => s.trim()).filter(Boolean) }))}>{ui('run')}</Btn>
          </div>
          {sim && <div className="mt-2 text-[12px]">
            <div className="mb-1">{sim.changed} of {sim.total} recorded decisions would flip{sim.unknown ? ` · ${sim.unknown} cannot be re-judged (no line recorded)` : ''} · perms: <span className="mono">{sim.as.perms.join(', ')}</span></div>
            <table className="w-full"><tbody>{sim.rows.filter((r) => r.changed).map((r) => <tr key={r.id}><td className="mono">{r.id}</td><td>{r.principal}</td><td className="mono">{r.perm}@{r.scope}</td><td><Badge tone={statusTone(r.verdict)}>{r.verdict}</Badge> → <Badge tone={statusTone(r.simulated)}>{r.simulated}</Badge></td></tr>)}</tbody></table>
          </div>}
        </Card>
      </div>
    </>
  );
}
