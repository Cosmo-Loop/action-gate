/**
 * Dev requests — the screen where the agent changes code only through PRs.
 *  Left: request list · middle: conversation (live steps, confirmation cards) · right: changed files, gates, PR and diff of the selected request.
 *  The Dev.* catalog is enabled only when the server has actiongate.repos.json. Reads (Dev.list/status/diff) go through /api/agent/execute so they pass
 *  the same permission and input checks as the agent's own calls (a successful read is not audited; commands and every failure are).
 */
import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useAgentTurns } from '../lib/useAgentTurns';
import { TurnView } from './Agent';
import { Btn, Empty, Panel, fmtDT } from '../components/ui';

const MODEL_KEY = 'studio.agent.model';
interface Repo { id: string; base: string; allow: string[]; deny: string[]; gates: string[]; pr: string; maxActive: number }
// Dev.* results never echo free text the model wrote (title, request, commit message): the screen shows ids, state and the PR.
interface Req { reqId: string; repoId: string; status: string; branch: string; createdAt: string; pr: { url: string; state?: string; merged?: boolean; checkedAt?: string | null } | null; treeExists: boolean }
const ST: Record<string, string> = { open: 'text-amber', committed: 'text-blue', 'pr-opened': 'text-green', merged: 'text-green', 'pr-closed': 'text-red', closed: 'text-dim' };
/** Dev.status as adapter-dev returns it: one row per registered gate, judged on the current tree. */
export interface DevStatus {
  reqId: string; repoId: string; status: string; branch: string; base: string; createdAt: string; writes: number; gateRuns: number; commitsAhead: number; fingerprint: string;
  changed?: { status: string; path: string }[]; gates: { id: string; state: 'pass' | 'fail' | 'stale' | 'not-run' }[]; gatesCurrent: boolean;
  lastCommit: { sha: string; at: string } | null; note?: string;
  pr: { kind: string; url: string; number: number | null; state?: string; merged: boolean; mergedAt: string | null; checkedAt: string | null; checkError?: string } | null;
}
const GATE_TONE: Record<string, string> = { pass: 'text-green', fail: 'text-red', stale: 'text-amber', 'not-run': 'text-dim' };
const GATE_MARK: Record<string, string> = { pass: '✓', fail: '✗', stale: '~', 'not-run': '·' };
export function GateRows({ st }: { st: Pick<DevStatus, 'gates' | 'gatesCurrent'> }) {
  return (
    <div>
      <div className="text-dim mb-1">gates {st.gates.length === 0 ? 'none registered — nothing can be committed' : st.gatesCurrent ? '· all passed on the current tree' : '· not all passed on the current tree (commit and PR need every gate to pass)'}</div>
      {st.gates.map((g) => <div key={g.id} data-gate={g.state} className="mono"><span className={GATE_TONE[g.state] || 'text-muted'}>{GATE_MARK[g.state] || '?'}</span> {g.id} <span className="text-dim">{g.state === 'stale' ? 'ran on an earlier tree' : g.state}</span></div>)}
    </div>
  );
}
const exec = async <T,>(name: string, input: Record<string, unknown> = {}): Promise<T> => { const r = await api.agentExecute(name, input); if (!r.success) throw new Error(r.error || r.code || name); return r.data as T; };

export function Dev() {
  const qc = useQueryClient();
  const info = useQuery({ queryKey: ['agent-info'], queryFn: api.agentInfo });
  const cat = useQuery({ queryKey: ['agent-catalog'], queryFn: api.agentCatalog, enabled: !!info.data?.enabled, retry: false });
  const devOn = !!cat.data?.items.some((i) => i.name === 'Dev.repos');
  const models = useQuery({ queryKey: ['agent-models'], queryFn: () => api.agentModels(), enabled: !!info.data?.enabled, retry: false, staleTime: 10 * 60 * 1000 });
  const [model, setModel] = useState<string>(() => { try { return localStorage.getItem(MODEL_KEY) || ''; } catch { return ''; } });
  useEffect(() => { const m = models.data; if (!m) return; if (!model || !m.items.some((i) => i.id === model)) setModel(m.default); }, [models.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const repos = useQuery({ queryKey: ['dev-repos'], queryFn: () => exec<Repo[]>('Dev.repos'), enabled: devOn });
  const [repoId, setRepoId] = useState('');
  useEffect(() => { if (!repoId && repos.data?.length) setRepoId(repos.data[0].id); }, [repos.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = useQuery({ queryKey: ['dev-list'], queryFn: () => exec<{ total: number; items: Req[] }>('Dev.list'), enabled: devOn, refetchInterval: 15000 });
  const [sel, setSel] = useState<string | null>(null);
  const status = useQuery({ queryKey: ['dev-status', sel], queryFn: () => exec<DevStatus>('Dev.status', { reqId: sel }), enabled: !!sel, retry: false, refetchInterval: 30000 }); // the server checks PR status at the remote with a 60s TTL
  const [showDiff, setShowDiff] = useState(false);
  const diff = useQuery({ queryKey: ['dev-diff', sel, status.data?.fingerprint], queryFn: () => exec<{ text: string; lines: number; truncated: boolean }>('Dev.diff', { reqId: sel }), enabled: !!sel && showDiff });
  // select the request as soon as Dev.open runs: without a selection the resume context has no reqId and the model proposes Dev.open again
  const { turns, busy, ask, execute, resume, setActionText } = useAgentTurns(model, { maxSteps: 40, invalidate: ['dev-list', 'dev-status', 'dev-diff'], onExecuted: (obs) => {
    if (obs.name !== 'Dev.open' || !obs.ok) return;
    try { const d = JSON.parse(obs.summary) as { reqId?: string }; if (d?.reqId) setSel(d.reqId); } catch { /* ignore a summary that is not JSON */ }
  } });
  const [text, setText] = useState('');
  const run = () => {
    const v = text.trim(); if (!v || !repoId) return; setText('');
    ask(v, { repoId, ...(sel ? { reqId: sel, note: 'A request is already open — continue with this reqId instead of Dev.open' } : {}) });
  };
  const close = async (r: Req) => {
    const reason = window.prompt(`Close ${r.reqId} (remove worktree${r.pr ? '' : ' · delete branch'}). Reason:`, r.pr ? 'cleanup after merge' : 'discarded'); if (reason === null) return;
    try { await exec('Dev.close', { reqId: r.reqId, reason }); if (sel === r.reqId) setSel(null); ['dev-list', 'dev-status'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); } catch (e) { alert(String((e as Error).message)); }
  };
  const repo = useMemo(() => repos.data?.find((r) => r.id === repoId), [repos.data, repoId]);
  const st = status.data;

  return (
    <>
      <div className="flex items-center gap-3 shrink-0">
        <h1 className="text-[15px] font-semibold tracking-tight">Dev requests</h1>
        <span className="text-[11px] text-muted">Code changes only via PR — file writes in the request's isolated work tree (a git work tree, not an OS sandbox) run without confirmation; gates, open, commit, PR and close wait for a person (gates run without one only when the server injects an isolated gate runner); merging happens at the remote</span>
        {repo && <span className="ml-auto mono text-[11px] text-muted">{repo.id} · base {repo.base} · gates {repo.gates.join('/')} · PR {repo.pr}</span>}
      </div>
      {info.data && !info.data.enabled && <Empty>Agent disabled — configure a provider first</Empty>}
      {info.data?.enabled && cat.data && !devOn && <Empty>Disabled — add apps/server/actiongate.repos.json to enable the Dev.* catalog (see actiongate.repos.example.json)</Empty>}
      {devOn && (
        <>
          <div className="flex items-start gap-2 shrink-0">
            <select value={repoId} onChange={(e) => setRepoId(e.target.value)} className="h-8 rounded-md border border-line bg-bg0 px-2 text-[12px] text-ink outline-none">
              {repos.data?.map((r) => <option key={r.id} value={r.id}>{r.id}</option>)}
            </select>
            <textarea value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); run(); } }} rows={2} disabled={busy} /* Enter sends · Shift+Enter newline · ignored during IME composition */
              placeholder={`What to change — e.g. append a 'Reviewed' line to docs/MODELS.md; open a worktree, run the gates, then propose commit and PR${sel ? `  (continuing request ${sel})` : ''}  · Enter to send, Shift+Enter for a new line`}
              className="flex-1 rounded-md border border-line bg-bg0 px-3 py-1.5 text-[13px] text-ink placeholder:text-dim outline-none focus:border-amber/60 resize-none" />
            <select value={model} onChange={(e) => { setModel(e.target.value); try { localStorage.setItem(MODEL_KEY, e.target.value); } catch { /* */ } }} className="h-8 max-w-[260px] rounded-md border border-line bg-bg0 px-2 text-[12px] text-ink outline-none">
              {models.data?.items.map((m) => <option key={m.id} value={m.id}>{m.displayName}</option>) ?? <option value={model}>{model}</option>}
            </select>
            <Btn tone="primary" onClick={run} disabled={busy || !model || !repoId}>{busy ? 'Running…' : 'Ask'}</Btn>
          </div>
          <div className="grid grid-cols-[minmax(220px,1fr)_minmax(0,3fr)_minmax(260px,1.4fr)] gap-3 flex-1 min-h-0">
            {/* Request list */}
            <Panel pad={false} title="Requests" right={<span className="mono text-[10px] text-dim">{list.data?.total ?? 0}</span>}>
              <div className="h-full overflow-auto">
                {list.data?.items.map((r) => (
                  <button key={r.reqId} onClick={() => setSel(sel === r.reqId ? null : r.reqId)} className={`w-full text-left px-3 py-1.5 border-b border-line/60 ${sel === r.reqId ? 'bg-bg3' : 'hover:bg-bg2'}`}>
                    <div className="flex items-center gap-2"><span className="mono text-[11px] text-ink">{r.reqId}</span><span className={`mono text-[10px] ${ST[r.status] || 'text-muted'}`}>{r.status}</span>{!r.treeExists && r.status !== 'closed' && <span className="mono text-[10px] text-red">no worktree</span>}</div>
                    <div className="text-[11px] text-muted truncate mono">{r.branch}</div>
                    <div className="text-[10px] text-dim mono">{fmtDT(r.createdAt)}{r.pr ? ` · PR ${r.pr.merged ? 'merged' : r.pr.state ?? ''}` : ''}</div>
                  </button>
                ))}
                {list.data && list.data.total === 0 && <Empty>No open requests — describe one above and the agent proposes Dev.open</Empty>}
              </div>
            </Panel>
            {/* Conversation */}
            <Panel pad={false} title="Progress" right={<span className="mono text-[10px] text-dim">{turns.length}</span>}>
              <div className="h-full overflow-auto p-3 space-y-3">
                {turns.length === 0 && <Empty>Flow: observe with Dev.conventions/read/search → Dev.open (confirm) → Dev.write (automatic) → Dev.gates (confirm) → Dev.commit (confirm) → Dev.pr (confirm)</Empty>}
                {turns.map((t) => <TurnView key={t.id} t={t} onText={(v) => setActionText(t.id, v)} onExec={() => void execute(t)} onResume={() => resume(t)} busy={busy} />)}
              </div>
            </Panel>
            {/* Selected request detail */}
            <Panel pad={false} title={sel ? <span className="mono">{sel}</span> : 'Request detail'} right={sel && list.data ? <Btn size="sm" tone="danger" onClick={() => { const r = list.data!.items.find((x) => x.reqId === sel); if (r) void close(r); }}>Close</Btn> : null}>
              <div className="h-full overflow-auto p-3 text-[11px] space-y-3">
                {!sel && <Empty>Pick a request on the left to see its changed files, gates and PR</Empty>}
                {sel && status.isError && <div className="text-red">{String((status.error as Error)?.message)}</div>}
                {st && (
                  <>
                    <div><div className="text-ink text-[13px] mono">{st.branch}</div><div className="text-dim mono">← {st.base} · {st.status} · commits {st.commitsAhead} · writes {st.writes} · gate runs {st.gateRuns}{st.lastCommit ? ` · last commit ${st.lastCommit.sha}` : ''}</div></div>
                    {st.note && <div className="rounded-md border border-amber/60 bg-amber/5 p-2 text-amber">{st.note}</div>}
                    <div>
                      <div className="text-dim mb-1">changed files {st.changed?.length ?? 0} <Btn size="sm" tone="ghost" onClick={() => setShowDiff((v) => !v)}>{showDiff ? 'Hide diff' : 'Show diff'}</Btn></div>
                      {st.changed?.map((c) => <div key={c.path} className="mono"><span className="text-dim mr-2">{c.status}</span>{c.path}</div>)}
                      {showDiff && diff.data && <pre className="whitespace-pre rounded-md border border-line bg-bg0 p-2 mt-1 text-[10.5px] leading-[15px] max-h-[40vh] overflow-auto">{diff.data.text || '(no changes)'}</pre>}
                    </div>
                    <GateRows st={st} />
                    <div>
                      <div className="text-dim mb-1">PR</div>
                      {st.pr ? <div><a className="text-amber mono" href={st.pr.url} target="_blank" rel="noreferrer">{st.pr.url}</a><div className="text-dim mono text-[10px]">{st.pr.merged ? `merged ${st.pr.mergedAt ? fmtDT(st.pr.mergedAt) : ''}` : st.pr.state ?? ''}{st.pr.checkedAt ? ` · checked ${fmtDT(st.pr.checkedAt)}` : ''}{st.pr.checkError ? ` · check failed ${st.pr.checkError}` : ''}</div></div> : <span className="text-dim">none yet — Dev.pr after a commit with passing gates</span>}
                    </div>
                  </>
                )}
              </div>
            </Panel>
          </div>
        </>
      )}
    </>
  );
}
