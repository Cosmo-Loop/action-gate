/**
 * Agent — operations copilot (ActionGate operating ActionGate). The only screen that uses a model; the Query tab is deterministic search.
 *  Flow (loop): request → model proposal → core gate (citation, permission, catalog) → queries run automatically and return to the model as observations → … →
 *   final answer (cited knowledge nodes or observation evidence), or stop at a command proposal → a person clicks [Execute (confirm)] → the result is fed back
 *   as an observation and the turn continues by itself ([Continue] only retries that step if it stopped).
 *  The model is picked per request from the list the provider returned (closed set). Promotion cannot happen here — the human button lives on the Nodes screen.
 */
import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type ModelTest, type AgentStep } from '../lib/api';
import { useAgentTurns, type Turn } from '../lib/useAgentTurns';
import { Btn, Empty, Panel, fmtTime } from '../components/ui';
import { AnswerClaims } from '../components/AnswerClaims';
import { GuardNotice, pendingFacts, turnNotes } from '../components/GuardNotice';
import { go } from '../lib/route';


const EXAMPLES = ['Show KB stats and propose a cleanup if there are stale or orphan nodes', 'How many nodes are pending review in the mes partition, and what are their titles?', 'Find the work standard for AP-100 on line L1 in the mes-sop source and summarise it', 'List the read-only database templates and what each returns', 'Re-ingest the product-docs source'];
const STATUS: Record<string, { label: string; cls: string }> = {
  answered: { label: 'answered', cls: 'border-green/60 text-green' }, 'needs-confirm': { label: 'awaiting confirm', cls: 'border-amber/60 text-amber' },
  rejected: { label: 'rejected', cls: 'border-red/60 text-red' }, budget: { label: 'budget exceeded', cls: 'border-line text-muted' }, error: { label: 'error', cls: 'border-red/60 text-red' },
};
const MODEL_KEY = 'studio.agent.model';
const SIDE_KEY = 'studio.agent.side'; // whether the catalog/audit side panel is open (collapsed by default — conversation takes full width)

export function Agent() {
  const qc = useQueryClient();
  const info = useQuery({ queryKey: ['agent-info'], queryFn: api.agentInfo });
  const enabled = !!info.data?.enabled;
  const cat = useQuery({ queryKey: ['agent-catalog'], queryFn: api.agentCatalog, enabled, retry: false });
  const models = useQuery({ queryKey: ['agent-models'], queryFn: () => api.agentModels(), enabled, retry: false, staleTime: 10 * 60 * 1000 });
  const audit = useQuery({ queryKey: ['agent-audit'], queryFn: api.agentAudit, enabled, refetchInterval: 10000 });
  const [text, setText] = useState('');
  const [model, setModel] = useState<string>(() => { try { return localStorage.getItem(MODEL_KEY) || ''; } catch { return ''; } });
  const [side, setSide] = useState<boolean>(() => { try { return localStorage.getItem(SIDE_KEY) === '1'; } catch { return false; } });
  const toggleSide = () => setSide((v) => { const n = !v; try { localStorage.setItem(SIDE_KEY, n ? '1' : '0'); } catch { /* convenience only */ } return n; });
  useEffect(() => { const m = models.data; if (!m) return; if (!model || !m.items.some((i) => i.id === model)) setModel(m.default); }, [models.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const pickModel = (v: string) => { setModel(v); try { localStorage.setItem(MODEL_KEY, v); } catch { /* remembering the choice is a convenience */ } };
  // grouped by provider — model refs are '<provider>::<model>'
  const modelGroups = useMemo(() => {
    const d = models.data; if (!d) return [] as { id: string; label: string; ok: boolean; items: { id: string; displayName: string }[] }[];
    return d.providers.map((p) => ({ id: p.id, label: p.label, ok: p.ok, items: d.items.filter((m) => m.provider === p.id) })).filter((g) => g.items.length);
  }, [models.data]);
  const [tests, setTests] = useState<Record<string, { busy: boolean; r?: ModelTest }>>({}); // per-provider test-call results
  const { turns, busy, ask, execute, resume, setActionText } = useAgentTurns(model);
  const run = () => { const v = text.trim(); if (!v) return; setText(''); ask(v); };
  return (
    <>
      <div className="flex items-center gap-3 shrink-0">
        <h1 className="text-[15px] font-semibold tracking-tight">Agent</h1>
        <span className="text-[11px] text-muted">Operations copilot — the model proposes, the gate and a person decide · reads run on their own, writes wait for confirmation · promotion is not possible here</span>
        {enabled && <span className="ml-auto mono text-[11px] text-muted">providers {models.data?.providers.length ?? info.data?.providers.length ?? 0} · actions {cat.data?.items.length ?? 0}</span>}
        {enabled && <Btn size="sm" tone="ghost" onClick={toggleSide} title="Open/collapse the closed catalog and audit log — collapsed, the conversation takes full width">{side ? 'Hide catalog · audit ▸' : '◂ Catalog · audit'}</Btn>}
      </div>
      {info.data && !enabled && <Empty>Disabled — configure a provider in apps/server/actiongate.providers.json or via ANTHROPIC_API_KEY / OPENAI_BASE_URL in .env</Empty>}
      {enabled && (
        <>
          <div className="flex items-center gap-2 shrink-0">
            {/* Input convention: Enter sends · Shift+Enter inserts a newline · Enter is ignored during IME composition */}
            <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); run(); } }}
              placeholder="Operations request — e.g. report stats for the mes partition and propose a cleanup if there are orphans / re-ingest product-docs"
              className="flex-1 rounded-md border border-line bg-bg0 px-3 py-1.5 text-[13px] text-ink placeholder:text-dim outline-none focus:border-amber/60 resize-none" disabled={busy} />
            <select value={model} onChange={(e) => pickModel(e.target.value)} className="h-8 max-w-[320px] rounded-md border border-line bg-bg0 px-2 text-[12px] text-ink outline-none focus:border-amber/60" title="Provider › model — chosen per request">
              {modelGroups.length ? modelGroups.map((g) => (
                <optgroup key={g.id} label={`${g.label}${g.ok ? '' : ' (unreachable)'}`}>
                  {g.items.map((m) => <option key={m.id} value={m.id}>{m.displayName === m.id.split('::')[1] ? m.displayName : `${m.displayName} · ${m.id.split('::')[1]}`}</option>)}
                </optgroup>
              )) : <option value={model}>{model || 'no models listed'}</option>}
            </select>
            <Btn tone="primary" onClick={run} disabled={busy || !model}>{busy ? 'Running…' : 'Ask'}</Btn>
          </div>
          {/* Provider status — ActionGate only knows address, model list, reachability and latency (device metrics are not its concern). Local LLMs (Ollama etc.) also report loaded models */}
          {models.data?.providers.length ? (
            <div className="flex flex-wrap items-center gap-2 shrink-0 text-[11px]">
              {models.data.providers.map((p) => {
                // loaded models (Ollama /api/ps): name + VRAM GB — shows which model is currently resident when several alternate
                const loaded = (p.loadedModels || []).map((l) => `${l.name}${l.sizeVram ? ` ${(l.sizeVram / 1e9).toFixed(1)}GB` : ''}`).join(', ');
                const t = tests[p.id];
                return (
                  <span key={p.id} className={`inline-flex items-center gap-1.5 rounded-md border px-2 h-6 ${p.ok ? 'border-line text-muted' : 'border-red/60 text-red'}`} title={p.error || `${p.kind} · ${p.models} models${loaded ? ` · loaded ${loaded}` : ''}`}>
                    <span className={`inline-block w-1.5 h-1.5 rounded-full ${p.ok ? 'bg-green' : 'bg-red'}`} />
                    <span className="text-ink">{p.label}</span>
                    <span className="mono">{p.ok ? `${p.latencyMs ?? '?'}ms · ${p.models} models${p.loadedModels ? ` · loaded ${loaded || 'none'}` : ''}` : (p.error || 'unreachable').slice(0, 60)}</span>
                    {p.ok && <button className="mono text-[10px] text-amber hover:underline disabled:opacity-50" disabled={!!t?.busy} title="One round trip with a minimal prompt — reachable and 'can produce a proposal' are different things (uses the selected model if it belongs to this provider, else the first one)"
                      onClick={() => { const id = model.startsWith(`${p.id}::`) ? model : models.data!.items.find((m) => m.provider === p.id)?.id; if (!id) return; setTests((s) => ({ ...s, [p.id]: { busy: true } })); api.agentModelTest(id).then((r) => setTests((s) => ({ ...s, [p.id]: { busy: false, r } }))).catch((e) => setTests((s) => ({ ...s, [p.id]: { busy: false, r: { model: id, ok: false, ms: 0, error: String((e as Error).message) } } }))); }}>{t?.busy ? 'Testing…' : 'Test'}</button>}
                    {t?.r && <span className={`mono text-[10px] ${t.r.ok ? 'text-green' : 'text-red'}`} title={t.r.ok ? `${t.r.model} · claims ${t.r.claims} · ${t.r.sample ?? ''}` : t.r.error}>{t.r.ok ? `✓ ${(t.r.ms / 1000).toFixed(1)}s` : `✗ ${(t.r.error || '').slice(0, 40)}`}</span>}
                  </span>
                );
              })}
              {models.data.defaults && <span className="mono text-[10px] text-dim" title="Default model per role — defaults in apps/server/actiongate.providers.json (or env / core defaults)">default agent {models.data.defaults.agent.split('::')[1] ?? models.data.defaults.agent} · copilot {models.data.defaults.copilot.split('::')[1] ?? models.data.defaults.copilot} · draft {models.data.defaults.draft.split('::')[1] ?? models.data.defaults.draft}</span>}
              <Btn tone="ghost" size="sm" title="Re-check provider status" onClick={() => api.agentModels(true).then(() => qc.invalidateQueries({ queryKey: ['agent-models'] }))}>Check</Btn>
            </div>
          ) : null}
          <div className="flex flex-wrap gap-1.5 shrink-0">
            {EXAMPLES.map((e) => <button key={e} onClick={() => setText(e)} className="text-[11px] px-2 h-6 rounded-md border border-line text-muted hover:text-ink hover:bg-bg2">{e}</button>)}
          </div>
          <div className={`grid gap-3 flex-1 min-h-0 ${side ? 'grid-cols-[minmax(0,3fr)_minmax(0,2fr)]' : 'grid-cols-1'}`}>
            <Panel pad={false} title="Conversation" right={<span className="mono text-[10px] text-dim">{turns.length}</span>}>
              <div className="h-full overflow-auto p-3 space-y-3">
                {turns.length === 0 && <Empty>Type a request: the model runs the read actions it needs on its own and builds an answer; write actions wait for your confirmation</Empty>}
                {turns.map((t) => <TurnView key={t.id} t={t} onText={(v) => setActionText(t.id, v)} onExec={() => void execute(t)} onResume={() => resume(t)} busy={busy} />)}
              </div>
            </Panel>
            {side && <div className="flex flex-col gap-3 min-h-0 min-w-0">
              <Panel pad={false} title="Closed catalog" right={<span className="mono text-[10px] text-dim">{cat.data?.items.length ?? 0}</span>}>
                <div className="h-full overflow-auto">
                  {cat.data?.items.map((i) => (
                    <div key={i.name} className="px-3 py-1.5 border-b border-line/60 text-[11px]">
                      <div className="flex items-center gap-2"><span className="mono text-ink">{i.name}</span><span className={`mono text-[10px] ${i.kind === 'command' ? 'text-amber' : 'text-muted'}`}>{i.kind}</span><span className="mono text-[10px] text-dim ml-auto">{i.permission}</span></div>
                      <div className="text-dim truncate">{i.desc}</div>
                    </div>
                  ))}
                  {cat.isError && <Empty>Failed to load catalog</Empty>}
                </div>
              </Panel>
              <Panel pad={false} title="Audit log" right={<span className="mono text-[10px] text-dim">last {audit.data?.length ?? 0}</span>}>
                <div className="h-full overflow-auto">
                  {audit.data?.map((a, i) => {
                    const r = a as { kind?: string; request?: string; status?: string; steps?: number; model?: string; name?: string; ok?: boolean; error?: string };
                    return (
                      <div key={i} className="px-3 py-1 border-b border-line/60 text-[10.5px] mono flex gap-2">
                        <span className="text-dim shrink-0">{fmtTime(String(a.at ?? ''))}</span>
                        <span className={r.kind === 'ask' ? 'text-muted' : r.ok === false ? 'text-red' : 'text-green'}>{r.kind === 'ask' ? `ask · ${r.status ?? ''}${r.steps ? ` ${r.steps} steps` : ''} · ${r.request ?? ''}` : `${r.name} · ${r.ok ? 'ok' : r.error ?? 'fail'}`}</span>
                      </div>
                    );
                  })}
                  {audit.data?.length === 0 && <Empty>No records</Empty>}
                </div>
              </Panel>
            </div>}
          </div>
        </>
      )}
    </>
  );
}

const STEPS_KEY = 'studio.agent.steps'; // default for expanding steps (per-viewer convenience) — collapsed by default: the answer comes first, steps are a one-line summary
export function TurnView({ t, onText, onExec, onResume, busy }: { t: Turn; onText: (v: string) => void; onExec: () => void; onResume: () => void; busy: boolean }) {
  const [open, setOpen] = useState<Record<number, boolean>>({});
  const [steps, setSteps] = useState<boolean>(() => { try { return localStorage.getItem(STEPS_KEY) === '1'; } catch { return false; } });
  const toggleSteps = () => setSteps((v) => { const n = !v; try { localStorage.setItem(STEPS_KEY, n ? '1' : '0'); } catch { /* convenience only */ } return n; });
  const o = t.out;
  const st = o ? STATUS[o.status] : null;
  const totalMs = o ? o.trace.reduce((m, s) => m + (s.ms || 0), 0) : 0;
  // clicking 'observation #N' in an evidence string opens that step
  const openStep = (n: number) => { setSteps(true); setOpen((x) => ({ ...x, [n]: true })); };
  const evidenceRefs = (ev: string) => [...ev.matchAll(/#(\d+)/g)].map((m) => Number(m[1])).filter((n) => o?.trace.some((s) => s.step === n));
  const summaryLine = o ? o.trace.map((s) => { const a = s.proposal.action; const ob = s.observation; return !a ? 'answer' : `${a.name}${a.rejected ? '✗' : ob ? (ob.ok ? '✓' : '✗') : ''}`; }).join(' → ') : '';
  return (
    <div className="rounded-md border border-line bg-bg1 p-3 space-y-2 rise">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-[11px] text-dim mono">{fmtTime(t.at)}</span><span className="text-[13px] text-ink">{t.request}</span>
        {st && <span className={`mono text-[10px] px-1 rounded-sm border ${st.cls}`}>{st.label}</span>}
        {o && <span className="mono text-[10px] text-dim ml-auto">{o.model} · {o.trace.length} steps · {(totalMs / 1000).toFixed(1)}s · tokens {o.usage.input}/{o.usage.output}</span>}
      </div>
      {t.running && (
        <div className="text-[11px] border-t border-line pt-2">
          <div className="text-amber mb-1">{t.continuing ? 'Continuing' : 'Running'} · {t.live.length} steps <span className="animate-pulse">…</span></div>
          <div className="space-y-1">{t.live.map((s) => <StepRow key={s.step} s={s} open={false} toggle={() => {}} />)}</div>
        </div>
      )}
      {t.error && <div className="text-[11px] text-red">{t.error}</div>}
      {o && (
        <>
          {/* Answer first — evidence as a badge (tooltip); 'observation #N' opens that step on click; unchecked claims are marked per claim */}
          <AnswerClaims answer={o.answer} answerRequiresConfirm={o.answerRequiresConfirm} dropped={o.droppedClaims} error={o.error} refsOf={evidenceRefs} onOpenStep={openStep} />
          {turnNotes(o).map((n) => <div key={n} data-turn-note className="text-[11px] text-amber">{n}</div>)}
          {o.pendingAction && (
            <div className="text-[11px] border-t border-line pt-2">
              <div className="flex items-center gap-2 mb-1"><span className="text-dim">Write action — awaiting confirmation</span><span className="mono text-ink">{o.pendingAction.name}</span><span className="mono text-[10px] px-1 rounded-sm border border-amber/60 text-amber">command · confirmation required</span></div>
              <GuardNotice guard={o.pendingAction.guard} />
              {pendingFacts(o.pendingAction).map((f) => <div key={f} data-pending-fact className="text-dim mb-0.5">{f}</div>)}
              {o.pendingAction.note && <div className="text-dim mb-1">{o.pendingAction.note}</div>}
              <textarea value={t.actionText ?? ''} onChange={(e) => onText(e.target.value)} rows={3} disabled={!!t.execObs} className="w-full rounded-md border border-line bg-bg0 p-2 mono text-[11px] text-ink outline-none focus:border-amber/60 disabled:opacity-60" />
              <div className="flex items-center gap-2 mt-1">
                {!t.execObs && <Btn size="sm" tone="primary" onClick={onExec} disabled={busy || t.executing}>Execute (confirm)</Btn>}
                {t.execObs && <Btn size="sm" tone="verify" onClick={onResume} disabled={busy} title="The turn continues by itself after execution; use this only if it stopped — feeds the execution result back as an observation again">Continue →</Btn>}
                {t.execErr && <span className="text-red">{t.execErr}</span>}
                {t.execObs && <span className="text-dim">Execution {t.execObs.ok ? 'succeeded' : 'failed'} — recorded as observation #{t.execObs.step}</span>}
              </div>
              {t.exec !== undefined && <pre className="whitespace-pre-wrap rounded-md border border-line bg-bg0 p-2 mt-1 text-[10.5px] leading-[15px] max-h-60 overflow-auto">{JSON.stringify(t.exec, null, 2)}</pre>}
            </div>
          )}
          {/* Steps collapse to a one-line summary — expand for the full detail (proposal → gate → observation) */}
          <div className="text-[11px] border-t border-line pt-2">
            <button onClick={toggleSteps} className="w-full text-left flex items-center gap-2 text-dim hover:text-ink">
              <span className="mono text-[10px]">{steps ? '▾' : '▸'}</span>
              <span>Steps {o.trace.length}</span>
              <span className="mono text-[10px] truncate">{summaryLine}</span>
              {o.error && <span className="text-red ml-auto shrink-0">{o.error}</span>}
            </button>
            {steps && (
              <div className="space-y-1 mt-1">
                {o.trace.map((s) => <StepRow key={s.step} s={s} open={!!open[s.step]} toggle={() => setOpen((x) => ({ ...x, [s.step]: !x[s.step] }))} />)}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export function StepRow({ s, open, toggle }: { s: AgentStep; open: boolean; toggle: () => void }) {
  const a = s.proposal.action; const ob = s.observation;
  const tone = !a ? 'text-green' : a.rejected ? 'text-red' : a.kind === 'command' ? 'text-amber' : 'text-ink';
  return (
    <div className="rounded-md border border-line/60 bg-bg0">
      <button onClick={toggle} className="w-full text-left px-2 py-1 flex items-center gap-2 hover:bg-bg2">
        <span className="mono text-[10px] text-dim w-8 shrink-0">#{s.step}</span>
        <span className={`mono ${tone}`}>{!a ? 'final answer' : a.rejected ? `rejected ${a.name}` : `${a.name}`}</span>
        {a && !a.rejected && <span className="mono text-[10px] text-dim">{a.kind}</span>}
        {ob && <span className={`text-[10px] ${ob.ok ? 'text-green' : 'text-red'}`}>{ob.rejected ? 'gate rejected' : a?.kind === 'command' ? (ob.ok ? (s.auto || ob.auto ? 'auto-run without confirmation (isolated work tree)' : 'executed (human confirmed)') : 'execution failed') : ob.ok ? 'observation ok' : 'execution failed'}</span>}
        <span className="ml-auto mono text-[10px] text-dim">{s.ms}ms{s.usage ? ` · ${s.usage.input}/${s.usage.output}` : ''}</span>
      </button>
      {open && (
        <div className="px-2 pb-2 text-[10.5px] space-y-1">
          {ob?.input !== undefined && <pre className="whitespace-pre-wrap mono text-dim">input {JSON.stringify(ob.input)}</pre>}
          {a?.rejected && <div className="text-red">{a.reason}</div>}
          {ob && <pre className="whitespace-pre-wrap rounded-md border border-line bg-bg1 p-2 leading-[15px] max-h-56 overflow-auto">{pretty(ob.summary)}</pre>}
          {s.retrieved.length ? <div className="text-dim">evidence candidates {s.retrieved.slice(0, 5).map((r) => <button key={r} onClick={() => go('nodes', r)} className="mono hover:text-amber mr-2">{r.split('/').slice(-1)[0].slice(0, 40)}</button>)}</div> : null}
        </div>
      )}
    </div>
  );
}

function pretty(s: string): string { try { return JSON.stringify(JSON.parse(s), null, 2); } catch { return s; } }
