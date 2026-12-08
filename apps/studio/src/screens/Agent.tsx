/**
 * Agent — operations copilot (ActionGate operating ActionGate). The only screen that uses a model; the Query tab is deterministic search.
 *  Flow (loop): request → model proposal → core gate (catalogue, input, permission; each claim judged by what it cites) → queries run automatically and return
 *   to the model as observations → … → final answer, or stop at a command proposal → a person clicks [Confirm and run] on its card, once (no dialog follows) →
 *   the result is fed back as an observation and the turn continues by itself ([Continue] only retries that step if it stopped).
 *  The model is picked per request from the list the provider returned (closed set). Promotion cannot happen here — the human button lives on the Nodes screen.
 *  A turn is drawn as lanes (components/TurnView.tsx): the model proposes | the gate decides | a person confirms | then the host runs it.
 */
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type ModelTest } from '../lib/api';
import { useAgentTurns } from '../lib/useAgentTurns';
import { Button, Empty, Icon, KindTag, LanesExplained, Loading, ModelSelect, Note, Notice, Panel, StatusDot, TurnView, fmtTime } from '../components';

export { TurnView } from '../components/TurnView';

const EXAMPLES = ['Show KB stats and propose a cleanup if there are stale or orphan nodes', 'How many nodes are pending review in the mes partition, and what are their titles?', 'Find the work standard for AP-100 on line L1 in the mes-sop source and summarise it', 'List the read-only database templates and what each returns', 'Re-ingest the product-docs source'];
const MODEL_KEY = 'studio.agent.model';
const SIDE_KEY = 'studio.agent.side'; // whether the catalog/audit side panel is open (collapsed by default — conversation takes full width)

type AuditRecord = { at?: string; kind?: string; request?: string; status?: string; reason?: string; steps?: number; model?: string; name?: string; user?: string; ok?: boolean; code?: string; error?: string };
/** One audit record as a line, from the fields the server wrote. */
function auditLine(r: AuditRecord): string {
  if (r.kind === 'ask') return `ask · ${r.status ?? ''}${r.reason ? ` (${r.reason})` : ''}${r.steps ? ` · ${r.steps} steps` : ''} · ${r.request ?? ''}`;
  if (r.kind === 'model-test' || r.kind === 'model-retry') return `${r.kind} · ${r.model ?? ''} · ${r.ok ? 'ok' : r.error ?? 'failed'}`;
  return `${r.name ?? '?'} · ${r.kind ?? ''}${r.user ? ` · ${r.user}` : ''} · ${r.ok ? 'ok' : [r.code, r.error].filter(Boolean).join(': ') || 'failed'}`;
}

export function Agent() {
  const qc = useQueryClient();
  const info = useQuery({ queryKey: ['agent-info'], queryFn: api.agentInfo });
  const enabled = !!info.data?.enabled;
  const health = useQuery({ queryKey: ['health'], queryFn: api.health, refetchInterval: 15000 });
  const cat = useQuery({ queryKey: ['agent-catalog'], queryFn: api.agentCatalog, enabled, retry: false });
  const models = useQuery({ queryKey: ['agent-models'], queryFn: () => api.agentModels(), enabled, retry: false, staleTime: 10 * 60 * 1000 });
  const audit = useQuery({ queryKey: ['agent-audit'], queryFn: api.agentAudit, enabled, refetchInterval: 10000 });
  const [text, setText] = useState('');
  const [model, setModel] = useState<string>(() => { try { return localStorage.getItem(MODEL_KEY) || ''; } catch { return ''; } });
  const [side, setSide] = useState<boolean>(() => { try { return localStorage.getItem(SIDE_KEY) === '1'; } catch { return false; } });
  const [examples, setExamples] = useState(false);
  const toggleSide = () => setSide((v) => { const n = !v; try { localStorage.setItem(SIDE_KEY, n ? '1' : '0'); } catch { /* convenience only */ } return n; });
  useEffect(() => { const m = models.data; if (!m) return; if (!model || !m.items.some((i) => i.id === model)) setModel(m.default); }, [models.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const pickModel = (v: string) => { setModel(v); try { localStorage.setItem(MODEL_KEY, v); } catch { /* remembering the choice is a convenience */ } };
  const [tests, setTests] = useState<Record<string, { busy: boolean; r?: ModelTest }>>({}); // per-provider test-call results
  const { turns, busy, ask, execute, resume, patch, setActionText } = useAgentTurns(model);
  // The request input stays enabled while a turn runs (a disabled field drops the focus to the document): sending is what
  // waits. After a request is sent, and when a turn ends, the focus is on the input, ready for the next request
  const askEl = useRef<HTMLTextAreaElement | null>(null);
  const focusAsk = () => askEl.current?.focus({ preventScroll: true });
  const run = () => { const v = text.trim(); if (!v || busy || !model) return; setText(''); ask(v); focusAsk(); };
  const pick = (e: string) => { setText(e); setExamples(false); focusAsk(); };
  const operator = health.data?.operator ?? null;
  const actions = cat.data?.items.length;
  const exampleList = <div className="ex-list" role="group" aria-label="Example requests">{EXAMPLES.map((e) => <button key={e} type="button" className="ex" onClick={() => pick(e)}>{e}</button>)}</div>;

  return (
    <>
      <div className="scr-head">
        <h1 className="scr-title">Agent</h1>
        <p className="scr-cap">Reads run on their own, writes wait for a person. The catalogue lists all the agent may propose{actions ? `: ${actions} actions` : ''}.</p>
        <form className="composer" data-composer onSubmit={(e) => { e.preventDefault(); run(); }}>
          <span className="who" title="Who asks and who confirms: the server's operator. The principal never comes from the request or the model"><Icon name="person" /><span className="sr">Operator: </span><span className="mono">{operator ?? 'no operator'}</span></span>
          {/* Input convention: Enter sends · Shift+Enter inserts a newline · Enter is ignored during IME composition */}
          <textarea id="agent-ask" ref={askEl} className="inp" value={text} onChange={(e) => setText(e.target.value)} rows={1} aria-label="Request" disabled={!enabled}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); run(); } }}
            title={busy ? 'A turn is running: the next request can be written, and sent when it ends' : 'Enter sends · Shift+Enter starts a new line'} placeholder="Ask or tell the agent…" />
          <ModelSelect models={models.data} value={model} onChange={pickModel} disabled={!enabled} />
          <Button variant="primary" type="submit" loading={busy} disabled={!model || !enabled}>Ask</Button>
        </form>
      </div>

      {info.isLoading && <Loading>Asking the server whether a model provider is configured</Loading>}
      {info.isError && <Notice label="Agent unavailable">{String((info.error as Error)?.message ?? info.error)}</Notice>}
      {info.data && !enabled && (
        <Note>
          <b>No model provider is configured.</b> The agent is the only screen that needs a model. Configure a provider in <span className="mono">apps/server/actiongate.providers.json</span>, or set <span className="mono">ANTHROPIC_API_KEY</span> or <span className="mono">OPENAI_BASE_URL</span> in <span className="mono">apps/server/.env</span>, and restart the server.
        </Note>
      )}

      {enabled && (
        <div className="agent-bar">
          {/* Provider status — ActionGate only knows address, model list, reachability and latency (device metrics are not its concern). Local LLMs (Ollama etc.) also report loaded models */}
          {models.data?.providers.map((p) => {
            // loaded models (Ollama /api/ps): name + VRAM GB — shows which model is currently resident when several alternate
            const loaded = (p.loadedModels || []).map((l) => `${l.name}${l.sizeVram ? ` ${(l.sizeVram / 1e9).toFixed(1)}GB` : ''}`).join(', ');
            const t = tests[p.id];
            return (
              <span key={p.id} className={p.ok ? 'prov' : 'prov is-err'} title={p.error || `${p.kind} · ${p.models} models${loaded ? ` · loaded ${loaded}` : ''}`}>
                <StatusDot state={p.ok ? 'ok' : 'err'} label={p.ok ? 'reachable' : 'unreachable'} />
                <b>{p.label}</b>
                <span>{p.ok ? `${p.latencyMs ?? '?'} ms · ${p.models} models${p.loadedModels ? ` · loaded ${loaded || 'none'}` : ''}` : (p.error || 'unreachable').slice(0, 60)}</span>
                {p.ok && <button type="button" className="link" disabled={!!t?.busy} title="One round trip with a minimal prompt — reachable and 'can produce a proposal' are different things (uses the selected model if it belongs to this provider, else the first one)"
                  onClick={() => { const id = model.startsWith(`${p.id}::`) ? model : models.data!.items.find((m) => m.provider === p.id)?.id; if (!id) return; setTests((s) => ({ ...s, [p.id]: { busy: true } })); api.agentModelTest(id).then((r) => setTests((s) => ({ ...s, [p.id]: { busy: false, r } }))).catch((e) => setTests((s) => ({ ...s, [p.id]: { busy: false, r: { model: id, ok: false, ms: 0, error: String((e as Error).message) } } }))); }}>{t?.busy ? 'testing…' : 'test'}</button>}
                {t?.r && <span className={t.r.ok ? 't-ok' : 't-no'} title={t.r.ok ? `${t.r.model} · claims ${t.r.claims} · ${t.r.sample ?? ''}` : t.r.error}>{t.r.ok ? `test ok · ${(t.r.ms / 1000).toFixed(1)}s` : `test failed · ${(t.r.error || '').slice(0, 40)}`}</span>}
              </span>
            );
          })}
          {models.isError && <span className="prov is-err"><StatusDot state="err" />{String((models.error as Error)?.message ?? 'the model list could not be read')}</span>}
          {models.data?.defaults && <span title="Default model per role — defaults in apps/server/actiongate.providers.json (or env / core defaults)">default agent {models.data.defaults.agent.split('::')[1] ?? models.data.defaults.agent} · copilot {models.data.defaults.copilot.split('::')[1] ?? models.data.defaults.copilot} · draft {models.data.defaults.draft.split('::')[1] ?? models.data.defaults.draft}</span>}
          {models.data && <button type="button" className="link" title="Re-check provider status" onClick={() => api.agentModels(true).then(() => qc.invalidateQueries({ queryKey: ['agent-models'] }))}>check again</button>}
          <span className="r">
            {turns.length > 0 && <Button variant="ghost" size="sm" pressed={examples} onClick={() => setExamples((v) => !v)}>Examples</Button>}
            <Button size="sm" pressed={side} onClick={toggleSide} title="The closed catalogue and the audit log — closed, the conversation takes the full width">Catalogue · audit</Button>
          </span>
        </div>
      )}
      {enabled && examples && turns.length > 0 && exampleList}

      <div className={side && enabled ? 'agent-stage has-side' : 'agent-stage'}>
        <div className="turns" aria-label="Conversation">
          {turns.length === 0 && (
            <LanesExplained actions={actions} request={enabled ? <><p className="t-text">Nothing asked yet. This is how a turn will be drawn.</p>{exampleList}</> : undefined} />
          )}
          {turns.map((t) => (
            <TurnView key={t.id} t={t} onText={(v) => setActionText(t.id, v)} onExec={() => void execute(t)} onResume={() => resume(t)} busy={busy} operator={operator}
              onDismiss={(d) => patch(t.id, (x) => ({ ...x, meta: { ...x.meta, dismissed: d } }))} returnFocus={focusAsk} />
          ))}
        </div>
        {side && enabled && (
          <div className="agent-side">
            <Panel pad={false} title="Closed catalogue" right={<span className="count">{cat.data?.items.length ?? 0}</span>}>
              {cat.data?.items.map((i) => (
                <div key={i.name} className="cat-row">
                  <div className="h"><span className="mono">{i.name}</span><KindTag kind={i.kind} /><span className="perm">{i.permission}</span></div>
                  <p>{i.desc}</p>
                </div>
              ))}
              {cat.isError && <Empty title="The catalogue could not be read">{String((cat.error as Error)?.message ?? '')}</Empty>}
            </Panel>
            <Panel pad={false} title="Audit log" right={<span className="count">last {audit.data?.length ?? 0}</span>}>
              {audit.data?.map((a, i) => {
                const r = a as AuditRecord;
                return <div key={i} className={r.ok === false ? 'aud-row is-fail' : 'aud-row'}><span className="at">{fmtTime(String(r.at ?? ''))}</span><span className="what">{auditLine(r)}</span></div>;
              })}
              {audit.data?.length === 0 && <Empty>No records yet. Every request and every execution is written here by the server.</Empty>}
            </Panel>
          </div>
        )}
      </div>
    </>
  );
}
