import { useState } from 'react';
import { useAgentTurns, type Turn, type PendingAction } from '@cosmo-loop/action-gate-ui';
import { transport, OUTCOME_UNKNOWN } from '../lib/api';
import { useUI, type UIKey } from '../lib/i18n';
import { confirmDisabled, shown, endNotice, execErrKind, executions, fieldRows, stepState, viewSteps, waitingFor, type StepState } from './view';
import { Badge, Btn } from '../components/ui';

/** The copilot panel: a thin shell over the headless hook. The host decides only what to send (request + screen context) and how to draw:
 *  steps as they stream, the confirmation card (input editable), the gate's refusal, accepted claims with their evidence, dropped claims. */
export function CopilotPanel({ context, onExecuted }: { context: Record<string, unknown>; onExecuted: () => void }) {
  const ui = useUI();
  const { turns, busy, ask, execute, resume, setActionText } = useAgentTurns(transport, { maxSteps: 6, onResult: () => {} });
  const [text, setText] = useState('');
  const send = () => { const q = text.trim(); if (!q || busy) return; ask(q, context); setText(''); };
  return (
    <aside className="w-[420px] shrink-0 border-l border-line bg-card flex flex-col">
      <div className="h-10 px-3 flex items-center justify-between border-b border-line"><span className="font-semibold text-[13px]">{ui('copilot')}</span><span className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.05em]"><span className="text-dim">the model proposes</span><span className="rounded bg-gate px-1.5 py-0.5 text-on-gate">the gate decides</span><span className="rounded border border-person-line px-1.5 py-0.5 text-person-text">you confirm</span></span></div>
      <div className="flex-1 overflow-auto p-3 space-y-3">
        {turns.length === 0 && <div className="text-[12px] text-muted space-y-1"><div>Try:</div>{["Show today's work orders on L1", 'Raise WO-240 to 1050', 'Cancel WO-311 on L2, reason: duplicate', 'Release held lot LOT-0917', 'What does SOP-99 say about skipping the leak test?'].map((s) => <button key={s} onClick={() => ask(s, context)} className="block text-left text-ink underline hover:underline">{s}</button>)}</div>}
        {turns.map((t) => <TurnView key={t.id} t={t} onText={(v) => setActionText(t.id, v)} onExec={async () => { await execute(t); onExecuted(); }} onResume={() => resume(t)} />)}
      </div>
      <form className="p-3 border-t border-line flex gap-2" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <input aria-label={ui('ask')} value={text} onChange={(e) => setText(e.target.value)} placeholder={ui('ask')} className="flex-1 rounded-md border border-ctl bg-card px-2 py-1.5 text-[13px] outline-none focus:border-ink" />
        <Btn small disabled={busy || !text.trim()}>{ui('send')}</Btn>
      </form>
    </aside>
  );
}

/** The tag of a step. A refusal is the gate speaking: its black block, with the word in red. A command on the open card waits for a person. */
const STATE_BADGE: Record<StepState, { tone: 'gate-deny' | 'deny' | 'person' | 'ok' | 'dim'; label: UIKey }> = {
  refused: { tone: 'gate-deny', label: 'refused' }, waiting: { tone: 'person', label: 'pending' }, executed: { tone: 'ok', label: 'executed' },
  failed: { tone: 'deny', label: 'failed' }, 'not-run': { tone: 'dim', label: 'notRun' }, query: { tone: 'ok', label: 'queryRan' },
};

export function TurnView({ t, onText, onExec, onResume }: { t: Turn; onText: (v: string) => void; onExec: () => void; onResume: () => void }) {
  const ui = useUI();
  // every step, including the ones streaming in while the turn continues after a confirmation (view.ts)
  const steps = viewSteps(t); const pa = t.out?.pendingAction; const waiting = waitingFor(t);
  const refused = steps.filter((s) => s.proposal.action?.rejected);
  const runs = executions(steps); const notice = endNotice(t.out);
  return (
    <div className="rounded-lg border border-line overflow-hidden">
      <div className="px-3 py-2 bg-raised border-b border-line text-[13px] font-medium">{t.request}{t.running && <span className="ml-2 text-dim text-[11px]">…</span>}</div>
      <div className="px-3 py-2 space-y-2 text-[12px]">
        {steps.map((s, i) => { const st = stepState(s, i === steps.length - 1 ? waiting : null); return <div key={i} className="flex gap-2 items-start">
          <span className="mono text-dim w-6 shrink-0">#{s.step}</span>
          <div className="flex-1 min-w-0">
            {s.proposal.action ? <div><span className="mono">{s.proposal.action.name}</span> <Badge tone={STATE_BADGE[st].tone}>{ui(STATE_BADGE[st].label)}</Badge>
              {s.proposal.action.rejected && <div className="text-refuse-text mt-0.5">{s.proposal.action.reason}</div>}
              {s.observation && !s.observation.rejected && <details className="mt-0.5"><summary className="text-dim cursor-pointer">observation</summary><pre className="mono text-[11px] whitespace-pre-wrap break-all text-muted">{shown(s.observation.summary, 600)}</pre></details>}</div>
              : <span className="text-dim">answer</span>}
            {s.dropped.length > 0 && <details className="mt-0.5"><summary className="text-dim cursor-pointer">{s.dropped.length} {ui('dropped')}</summary>{s.dropped.map((d, j) => <div key={j} className="text-muted"><Badge tone="deny">{d.reason.split(':')[0]}</Badge> {d.text}</div>)}</details>}
          </div></div>; })}
        {t.out?.answer?.map((a, i) => <div key={i} className="border-l-2 border-ink bg-raised px-3 py-2"><div>{a.text}</div><div className="text-[11px] text-muted mt-1">{ui('evidence')}: {a.evidence}{a.requiresConfirm && <Badge tone="person" title={a.note}> {ui('needsHuman')}</Badge>}</div></div>)}
        {notice && !t.running && <div role="alert" className="rounded-md border border-refuse-line bg-refuse-wash text-refuse-text px-3 py-2"><b>{ui(notice.kind === 'refused' ? 'notDone' : 'unreadable')}</b>{notice.text && <div className="mono text-[11px] break-words">{shown(notice.text, 300)}</div>}</div>}
        {pa && !t.execObs && <ConfirmCard pa={pa} text={t.actionText} onText={onText} onExec={onExec} t={t} execErr={t.execErr} />}
        {runs.map((o, i) => <div key={i} className={`rounded-md px-3 py-2 ${o.ok ? 'border border-line bg-raised text-ink' : 'border border-refuse-line bg-refuse-wash text-refuse-text'}`}>
          <span className="mono">{o.name}</span> · {o.ok ? ui('executed') : ui('failed')} · <span className="mono">{shown(o.summary, 300)}</span></div>)}
        {!t.continuing && !t.running && t.execObs && <Btn small tone="ghost" onClick={onResume}>{ui('resume')}</Btn>}
        {t.error && <div className="text-refuse-text">{t.error}</div>}
        {t.out?.status === 'error' && !t.running && <div role="alert" className="text-refuse-text">{ui('turnError')}: {t.out.error ?? 'unknown error'}</div>}
        {refused.length === 0 && !pa && !notice && t.out && t.out.status !== 'error' && (!t.out.answer || t.out.answer.length === 0) && !t.running && <div className="text-muted">{t.out.status}{t.out.droppedClaims.length ? ` — nothing survived the gate (${t.out.droppedClaims.map((d) => d.reason.split(':')[0]).join(', ')})` : ''}</div>}
      </div>
    </div>
  );
}

/** What this host's server attaches to a pending command as `pendingAction.card` (host/card.mjs). Optional: a card without it still renders. */
interface CardInfo { desc?: string | null; permission?: string | null; scope?: { type: string; field: string; value: unknown } | null; request?: string; proposedBy?: string; afterObservations?: number[]; locked?: string[]; current?: Record<string, unknown> | null }
const show = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));

/** The confirmation card. A person can only confirm what they can read: what the action does, on which object and scope, every input
 *  field by name and value (nothing cut off), the object as it is now, the sentence they actually typed, and whether the model had read
 *  an observation before proposing. The raw JSON is still there, as an advanced editor. Nothing here has the focus by default. */
export function ConfirmCard({ pa, text, onText, onExec, t, execErr }: { pa: PendingAction; text: string; onText: (v: string) => void; onExec: () => void; t: Pick<Turn, 'running' | 'executing'>; execErr?: string }) {
  const ui = useUI();
  const c = (pa.card ?? {}) as CardInfo;
  let parsed: Record<string, unknown> | null = null;
  try { const v = JSON.parse(text); if (v && typeof v === 'object' && !Array.isArray(v)) parsed = v; } catch { /* shown below */ }
  const original = (pa.input && typeof pa.input === 'object' ? pa.input : {}) as Record<string, unknown>;
  const locked = new Set(c.locked ?? []);
  const setField = (k: string, raw: string) => { if (!parsed) return; const v = typeof original[k] === 'number' && raw.trim() !== '' && Number.isFinite(Number(raw)) ? Number(raw) : raw; onText(JSON.stringify({ ...parsed, [k]: v }, null, 1)); };
  const after = Array.isArray(c.afterObservations) ? c.afterObservations : [];
  return (
    <div className="rounded-md border-2 border-person-line bg-card p-2.5 space-y-1.5">
      <div className="lbl !text-person-text">{ui('pending')}</div>
      <div className="flex items-center justify-between gap-2"><span className="mono font-semibold text-[13px]">{pa.name}</span><span className="flex gap-1 shrink-0 whitespace-nowrap"><Badge tone="ink">command</Badge><Badge tone="dim">{ui('proposedBy')}</Badge></span></div>
      {c.desc && <div className="text-ink">{c.desc}</div>}
      {c.request && <div className="text-muted">{ui('youAsked')}: <span className="text-ink">“{c.request}”</span></div>}
      {(c.permission || c.scope) && <div className="text-muted">{ui('checkedOn')}: <span className="mono">{c.permission ?? '?'}{c.scope ? `@${c.scope.type}=${show(c.scope.value)}` : ' (plant-wide)'}</span></div>}
      {after.length > 0 && <div className="rounded bg-card px-2 py-1 text-person-text" role="note">{ui('afterObs')} {after.map((n) => `#${n}`).join(', ')} — {ui('afterObsHint')}</div>}
      {/* the core sets guard only when the input guard raised something above NONE on an allowed command: what the gate found suspicious */}
      {pa.guard && <div className="rounded border border-person-line bg-person-wash px-2 py-1 text-ink" role="note"><b className="text-person-text">{ui('guard')}: {pa.guard.level}</b>{pa.guard.reasons.map((r, i) => <div key={i}>{r}</div>)}</div>}
      <div className="max-h-56 overflow-auto rounded border border-line bg-card">
        <table className="w-full text-[12px]"><thead><tr className="text-dim text-left"><th className="px-2 py-1 font-normal">{ui('field')}</th><th className="px-2 py-1 font-normal">{ui('value')}</th></tr></thead>
          <tbody>{Object.keys(parsed ?? original).map((k) => <tr key={k} className="border-t border-line align-top">
            <td className="px-2 py-1 mono text-muted whitespace-nowrap">{k}{locked.has(k) && <span className="ml-1 text-dim">({ui('locked')})</span>}</td>
            <td className="px-2 py-1">{locked.has(k) || !parsed ? <span className="mono break-all">{show((parsed ?? original)[k])}</span>
              : <textarea aria-label={k} value={show(parsed[k] ?? '')} onChange={(e) => setField(k, e.target.value)} rows={fieldRows(show(parsed[k] ?? ''))} className="w-full rounded border border-line px-1 mono text-[12px] resize-y" />}</td></tr>)}</tbody></table>
      </div>
      {c.current !== undefined && <div className="rounded border border-line bg-card px-2 py-1"><div className="text-dim">{ui('current')}</div>{c.current ? <div className="mono break-all">{Object.entries(c.current).map(([k, v]) => <span key={k} className="mr-2">{k}: {show(v)}</span>)}</div> : <div className="text-muted">{ui('notFound')}</div>}</div>}
      {!parsed && <div className="text-refuse-text">{ui('badJson')}</div>}
      <details open={!parsed}><summary className="text-dim cursor-pointer">{ui('advanced')}</summary>
        <textarea aria-label="action input (editable JSON)" value={text} onChange={(e) => onText(e.target.value)} rows={4} className="mt-1 w-full rounded-md border border-line bg-card px-2 py-1 mono text-[12px]" />
      </details>
      <div className="flex items-center gap-2"><Btn small tone="decide" onClick={onExec} disabled={confirmDisabled(t, !!parsed)}>{ui('confirm')}</Btn><span className="text-[11px] text-muted">{pa.note}</span></div>
      {execErr && {
        // the answer was lost: the command may have run. Not a failure — confirming again is answered "already executed" if it did
        unknown: <div role="alert" className="rounded bg-card px-2 py-1 text-person-text"><b>{ui('outcomeUnknown')}</b> — {ui('outcomeUnknownHint')}</div>,
        // the proposal was used: the server says how it ended (the message names the outcome and the record)
        alreadyRan: <div role="status" className="rounded bg-card px-2 py-1 text-person-text"><b>{ui('alreadyRan')}</b> — {execErr} · {ui('alreadyRanHint')}</div>,
        error: <div className="text-refuse-text">{execErr}</div>,
      }[execErrKind(execErr, OUTCOME_UNKNOWN)]}
    </div>
  );
}
