/**
 * Dev requests — the agent changes code only through a pull request, and this screen shows how far each request got.
 *  · A request is drawn as its six steps (lib/devflow.ts): opened, written in its work tree, checked by the registered
 *    gates, committed, published as a pull request, merged at the remote. A step is done only when Dev.status says so; the
 *    step the request waits at is framed in orange when a person is what it waits for.
 *  · The registered gates and their results on the current tree are the black block of the screen: nothing is committed or
 *    published unless every one of them passed on the exact tree that is committed.
 *  · The conversation (the same lanes as the Agent screen, with its confirmation cards) is the other view of the detail.
 *  The Dev.* catalogue exists only when the server has actiongate.repos.json. Reads (Dev.repos/list/status/diff) go through
 *  /api/agent/execute, so they pass the same permission and input checks as the agent's own calls (a successful read is not
 *  audited; commands and every failure are).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { errorText } from '../lib/errors';
import { GATE_WORD, STEP_ORDER, STEP_RULE, devSteps, gateVerdict, listProgress, requestStatus, stepOfAction, type DevRepo, type DevRequest, type DevStatus, type Step, type StepId } from '../lib/devflow';
import { useAgentTurns, type Turn } from '../lib/useAgentTurns';
import { TurnView } from './Agent';
import { Button, Empty, Icon, Input, ListRow, Loading, ModelSelect, Need, Note, Notice, Panel, ScreenHeader, StatusPill, Tag, fmtDT } from '../components';

export type { DevStatus } from '../lib/devflow';

const MODEL_KEY = 'studio.agent.model';
const FILES_SHOWN = 12;
const CLOSE_OPEN_ID = 'dev-close-open';
const CLOSE_REASON_ID = 'dev-close-reason';
const exec = async <T,>(name: string, input: Record<string, unknown> = {}): Promise<T> => { const r = await api.agentExecute(name, input); if (!r.success) throw new Error(r.error || r.code || name); return r.data as T; };

/** The registered gates of a request and what each says about the current tree. Form first: a filled square passed, a cross
 *  failed (red, with the word), a hollow square has no result on this tree. It is drawn on the gate block. */
export function GateRows({ st }: { st: Pick<DevStatus, 'gates' | 'gatesCurrent'> }) {
  const v = gateVerdict(st);
  return (
    <div className="dgates">
      {st.gates.length > 0 && (
        <ul>
          {st.gates.map((g) => (
            <li key={g.id} data-gate={g.state}>
              <span className="mk" aria-hidden="true">{g.state === 'fail' ? <Icon name="cross" size={11} /> : null}</span>
              <span className="id mono">{g.id}</span>
              <span className="w">{GATE_WORD[g.state] ?? g.state}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="dgates-sum" data-ok={v.ok || undefined}>gates {st.gates.length === 0 ? '' : '· '}{v.text}</p>
    </div>
  );
}

/** A turn of the conversation that stopped at a command and waits for a person (not executed, not dismissed). */
const isWaiting = (t: Turn): boolean => t.out?.status === 'needs-confirm' && !!t.out.pendingAction && !t.execObs && !t.executing && !t.meta?.dismissed;
const waitingFor = (turns: readonly Turn[], reqId: string): Turn | undefined =>
  turns.find((t) => isWaiting(t) && (t.out!.pendingAction!.input as { reqId?: unknown } | undefined)?.reqId === reqId);

const STATE_WORD: Record<Step['state'], string> = { done: 'done', next: 'next', todo: 'not yet', fail: 'stopped', off: 'did not happen' };

/** The six steps of one request, from Dev.status. */
export function RequestSteps({ st, pending, onTalk, diff }: { st: DevStatus; /** the action of a card that waits in the conversation, for this request */ pending?: string; onTalk?: () => void; diff?: { open: boolean; toggle: () => void; text?: string; loading?: boolean; error?: string } }) {
  const steps = devSteps(st);
  const [allFiles, setAllFiles] = useState(false);
  const changed = st.changed ?? [];
  const files = allFiles ? changed : changed.slice(0, FILES_SHOWN);
  const gv = gateVerdict(st);
  const pendStep = pending ? stepOfAction(pending) : null;
  const body = (s: Step) => {
    switch (s.id) {
      case 'open': return (
        <>
          <p className="tl-f"><span className="mono">{st.branch}</span> <span className="dim">from</span> <span className="mono">{st.base}</span>{st.baseSha ? <span className="mono dim"> @ {st.baseSha.slice(0, 12)}</span> : null} <span className="dim">· opened {fmtDT(st.createdAt)}</span></p>
          {st.note && <Note>{st.note}</Note>}
        </>
      );
      case 'write': return (
        <>
          <p className="tl-f"><span className="mono">{st.writes}</span> write{st.writes === 1 ? '' : 's'} <span className="dim">·</span> <span className="mono">{changed.length}</span> changed file{changed.length === 1 ? '' : 's'} against the base
            {changed.length > 0 && diff && <Button size="sm" variant="ghost" pressed={diff.open} onClick={diff.toggle}>Diff</Button>}</p>
          {changed.length > 0 && (
            <ul className="tl-files">
              {files.map((c) => <li key={c.path}><span className="mono fst" title={c.status === 'M' ? 'modified' : c.status === 'A' ? 'added' : c.status === 'D' ? 'deleted' : c.status}>{c.status}</span><span className="mono">{c.path}</span></li>)}
              {changed.length > FILES_SHOWN && <li><button type="button" className="lnk" onClick={() => setAllFiles((v) => !v)} aria-expanded={allFiles}>{allFiles ? 'show fewer' : `show all ${changed.length}`}</button></li>}
            </ul>
          )}
          {diff?.open && (diff.loading ? <Loading>Reading the diff</Loading> : diff.error ? <p className="cc-err" role="alert">{diff.error}</p> : <pre className="well tl-diff" tabIndex={0} aria-label="Diff against the base">{diff.text || '(no changes)'}</pre>)}
        </>
      );
      case 'gates': return (
        <div className="tl-gate">
          <div className="tl-gate-h"><h3 className="lane-t">The gates <b>check</b></h3><span className="lane-s">{st.gates.length} registered · {st.gateRuns} run{st.gateRuns === 1 ? '' : 's'} so far</span></div>
          <GateRows st={st} />
          {!gv.ok && gv.code ? <p className="tl-gate-code">Dev.commit and Dev.pr are refused: <span className="mono">{gv.code}{gv.ids.length ? `: ${gv.ids.join(', ')}` : ''}</span></p> : null}
        </div>
      );
      case 'commit': return st.lastCommit
        ? <p className="tl-f"><span className="mono">{st.lastCommit.sha}</span> <span className="dim">· {fmtDT(st.lastCommit.at)} ·</span> <span className="mono">{st.commitsAhead}</span> commit{st.commitsAhead === 1 ? '' : 's'} ahead of the base</p>
        : st.commitsAhead > 0 ? <p className="tl-f"><span className="mono">{st.commitsAhead}</span> commit{st.commitsAhead === 1 ? '' : 's'} ahead of the base</p>
        : <p className="tl-f dim">Nothing is committed.{s.code ? <> A commit would be refused now: <span className="mono">{s.code}</span>.</> : changed.length === 0 ? ' There is nothing to commit yet.' : ''}</p>;
      case 'pr': return st.pr ? (
        <>
          <p className="tl-f">{/^https?:\/\//.test(st.pr.url) ? <a className="mono tl-url" href={st.pr.url} target="_blank" rel="noreferrer">{st.pr.url}</a> : <span className="mono tl-url">{st.pr.url}</span>}</p>
          <p className="tl-f dim"><span className="mono">{st.pr.kind}</span>{st.pr.number !== null ? <> · <span className="mono">#{st.pr.number}</span></> : null}{st.pr.state ? ` · ${st.pr.state}` : ''}{st.pr.checkedAt ? ` · looked up ${fmtDT(st.pr.checkedAt)}` : st.pr.kind === 'stub' ? ' · recorded locally, no remote' : ''}</p>
          {st.pr.checkError && <p className="cc-err" role="alert">The last lookup at the remote failed: <span className="mono">{st.pr.checkError}</span>. The state above is the last one known.</p>}
        </>
      ) : <p className="tl-f dim">No pull request.{s.code ? <> It would be refused now: <span className="mono">{s.code}</span>.</> : st.commitsAhead === 0 ? ' It needs a commit first.' : ''}</p>;
      case 'merge': return st.pr?.merged || st.status === 'merged' ? <p className="tl-f">Merged{st.pr?.mergedAt ? <span className="dim"> · {fmtDT(st.pr.mergedAt)}</span> : null}. The request takes no further writes, gates, commits or pull requests.</p>
        : st.status === 'pr-closed' ? <p className="tl-f tl-no">The pull request was closed at the remote without a merge (<span className="mono">pr-closed</span>). The request takes no further writes, gates, commits or pull requests.</p>
        : st.pr ? <p className="tl-f">The pull request is open. Merging is not in the catalogue: a person does it at the remote.</p>
        : <p className="tl-f dim">Nothing to merge yet.</p>;
    }
  };
  return (
    <ol className="tl" aria-label={`Steps of ${st.reqId}`}>
      {steps.map((s) => {
        const rule = STEP_RULE[s.id];
        const waits = (s.state === 'next' && s.person) || (!!pendStep && pendStep === s.id);
        return (
          <li key={s.id} className="tl-step" data-step={s.id} data-state={s.state} data-wait={waits || undefined}>
            <span className="tl-mark" aria-hidden="true">{s.state === 'done' ? <Icon name="check" size={11} /> : s.state === 'fail' ? <Icon name="cross" size={11} /> : null}</span>
            <div className="tl-b">
              <div className="tl-h">
                <h3 className="tl-t">{rule.title}</h3>
                {rule.action ? <span className="mono tl-a">{rule.action}</span> : <span className="tl-a">at the remote</span>}
                <span className="tl-w" data-state={s.state}>{waits ? 'waits for a person' : STATE_WORD[s.state]}</span>
                <span className="tl-who">{rule.person ? 'a person confirms' : 'no person asked'}</span>
              </div>
              {body(s)}
              {waits && (s.id !== 'merge' || pendStep === s.id) && (
                <p className="tl-wait">
                  {pendStep === s.id ? <>A proposal of <span className="mono">{pending}</span> waits for your confirmation in the conversation.{onTalk ? <Button size="sm" variant="review" onClick={onTalk}>Open the conversation</Button> : null}</>
                    : <>{rule.rule} Ask the agent for it above: its proposal stops at a confirmation card.</>}
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** The same six steps without a request: what each is and who it waits for. `gates` are the registered ids of a repository. */
export function StepsExplained({ gates }: { gates?: string[] }) {
  return (
    <ol className="tl tl-explain" aria-label="How a development request moves">
      {STEP_ORDER.map((id: StepId) => {
        const rule = STEP_RULE[id];
        return (
          <li key={id} className="tl-step" data-step={id} data-state="todo">
            <span className="tl-mark" aria-hidden="true" />
            <div className="tl-b">
              <div className="tl-h">
                <h3 className="tl-t">{rule.title}</h3>
                {rule.action ? <span className="mono tl-a">{rule.action}</span> : <span className="tl-a">at the remote</span>}
                <span className="tl-who">{rule.person ? 'a person confirms' : 'no person asked'}</span>
              </div>
              {id === 'gates' ? (
                <div className="tl-gate">
                  <div className="tl-gate-h"><h3 className="lane-t">The gates <b>check</b></h3><span className="lane-s">{gates ? `${gates.length} registered for this repository` : 'the commands you register'}</span></div>
                  {gates && gates.length > 0 && <ul className="dgates-ids">{gates.map((g) => <li key={g} className="mono">{g}</li>)}</ul>}
                  <p className="dgates-sum">{rule.rule} Nothing is committed or published unless every gate passed on the exact tree that is committed.</p>
                </div>
              ) : <p className="tl-f">{rule.rule}</p>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

const REPO_EXAMPLE = `{
  "repos": [
    {
      "id": "my-service",
      "path": "/path/to/checkout",
      "base": "main",
      "allow": ["src/**", "test/**", "docs/**"],
      "deny": ["**/.env", "**/node_modules/**"],
      "gates": [
        { "id": "typecheck", "cmd": "npm run typecheck" },
        { "id": "test", "cmd": "npm test" }
      ],
      "pr": { "kind": "stub" }
    }
  ]
}`;

/** No repository is registered: what registering one enables, and how. */
function NotRegistered() {
  return (
    <div className="dv-off">
      <Panel title="What a registered repository enables" className="dv-off-what">
        <p className="dv-lead">The <span className="mono">Dev.*</span> actions join the agent's catalogue: seven reads and six commands that give the agent exactly one way to change code. One request is one isolated git work tree and one branch; whatever the agent writes stays there until a person lets it out.</p>
        <StepsExplained />
      </Panel>
      <Panel title="How to register one" className="dv-off-how">
        <ol className="dv-how">
          <li>Copy <span className="mono">apps/server/actiongate.repos.example.json</span> to <span className="mono">apps/server/actiongate.repos.json</span>. The file is git-ignored.</li>
          <li>Give each repository an <span className="mono">id</span>, the <span className="mono">path</span> of a checkout, its <span className="mono">base</span> branch, and <span className="mono">allow</span>: the globs the agent may write. There is no default: nothing else is writable.</li>
          <li>List the <span className="mono">gates</span>: the commands that must pass (a build, a type check, a test run). A repository without gates can be read, and nothing can be committed in it.</li>
          <li>Choose <span className="mono">pr.kind</span>: <span className="mono">stub</span> records the pull request locally and uses no network; <span className="mono">gitea</span> and <span className="mono">github</span> push the branch and open it through the forge API, with the token read from the environment variable named in <span className="mono">pr.tokenEnv</span>.</li>
          <li>Restart the server. This screen then lists the repository, and the agent can open requests on it.</li>
        </ol>
        <pre className="well dv-json" tabIndex={0} aria-label="A minimal actiongate.repos.json">{REPO_EXAMPLE}</pre>
        <p className="dv-fine">Gates run on the server as its operating-system user and execute code the agent wrote, which is why each run waits for a person. Register only repositories every operator of this Studio may change. The whole reference is in <span className="mono">packages/adapter-dev/README.md</span>.</p>
      </Panel>
    </div>
  );
}

export function Dev() {
  const qc = useQueryClient();
  const info = useQuery({ queryKey: ['agent-info'], queryFn: api.agentInfo });
  // who confirms in this Studio: the server's operator, for the seal of a confirmed card (the same answer the rail reads)
  const health = useQuery({ queryKey: ['health'], queryFn: api.health, refetchInterval: 15000 });
  const operator = health.data?.operator ?? null;
  const cat = useQuery({ queryKey: ['agent-catalog'], queryFn: api.agentCatalog, enabled: !!info.data?.enabled, retry: false });
  const devOn = !!cat.data?.items.some((i) => i.name === 'Dev.repos');
  const models = useQuery({ queryKey: ['agent-models'], queryFn: () => api.agentModels(), enabled: !!info.data?.enabled, retry: false, staleTime: 10 * 60 * 1000 });
  const [model, setModel] = useState<string>(() => { try { return localStorage.getItem(MODEL_KEY) || ''; } catch { return ''; } });
  useEffect(() => { const m = models.data; if (!m) return; if (!model || !m.items.some((i) => i.id === model)) setModel(m.default); }, [models.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const repos = useQuery({ queryKey: ['dev-repos'], queryFn: () => exec<DevRepo[]>('Dev.repos'), enabled: devOn });
  const [repoId, setRepoId] = useState('');
  useEffect(() => { if (!repoId && repos.data?.length) setRepoId(repos.data[0].id); }, [repos.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = useQuery({ queryKey: ['dev-list'], queryFn: () => exec<{ total: number; items: DevRequest[] }>('Dev.list'), enabled: devOn, refetchInterval: 15000 });
  const [sel, setSel] = useState<string | null>(null);
  const [view, setView] = useState<'state' | 'talk'>('state');
  const status = useQuery({ queryKey: ['dev-status', sel], queryFn: () => exec<DevStatus>('Dev.status', { reqId: sel }), enabled: !!sel, retry: false, refetchInterval: 30000 }); // the server checks PR status at the remote with a 60s TTL
  const [showDiff, setShowDiff] = useState(false);
  const diff = useQuery({ queryKey: ['dev-diff', sel, status.data?.fingerprint], queryFn: () => exec<{ text: string; lines: number; truncated: boolean }>('Dev.diff', { reqId: sel }), enabled: !!sel && showDiff });
  // select the request as soon as Dev.open runs: without a selection the resume context has no reqId and the model proposes Dev.open again
  const { turns, busy, ask, execute, resume, patch, setActionText } = useAgentTurns(model, { maxSteps: 40, invalidate: ['dev-list', 'dev-status', 'dev-diff'], onExecuted: (obs) => {
    if (obs.name !== 'Dev.open' || !obs.ok) return;
    try { const d = JSON.parse(obs.summary) as { reqId?: string }; if (d?.reqId) setSel(d.reqId); } catch { /* ignore a summary that is not JSON */ }
  } });
  const [text, setText] = useState('');
  // the request input stays enabled while a turn runs, and takes the focus back when a turn ends (as on the Agent screen)
  const askEl = useRef<HTMLTextAreaElement | null>(null);
  const focusAsk = () => askEl.current?.focus({ preventScroll: true });
  const run = () => {
    const v = text.trim(); if (!v || !repoId || busy || !model) return; setText(''); setView('talk');
    ask(v, { repoId, ...(sel ? { reqId: sel, note: 'A request is already open — continue with this reqId instead of Dev.open' } : {}) });
    focusAsk();
  };
  const pickModel = (v: string) => { setModel(v); try { localStorage.setItem(MODEL_KEY, v); } catch { /* remembering the choice is a convenience */ } };
  // closing a request: a reason first, then the command (a person's own act, sent through the same execute route)
  const [closing, setClosing] = useState<{ reqId: string; reason: string; busy?: boolean; error?: string } | null>(null);
  const close = async () => {
    if (!closing || !closing.reason.trim()) return;
    const c = closing; setClosing({ ...c, busy: true, error: undefined });
    try { await exec('Dev.close', { reqId: c.reqId, reason: c.reason.trim() }); if (sel === c.reqId) setSel(null); setClosing(null); ['dev-list', 'dev-status'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); }
    catch (e) { setClosing({ ...c, busy: false, error: errorText(e) }); }
  };
  // The closing step keeps the focus: opened, it is in the reason field; cancelled, back on the button that opened it; sent,
  // on the request input (the request is gone); failed, in the reason field again, beside the failure. A person who moved
  // the focus elsewhere meanwhile (picked another request) keeps their place
  const wasClosing = useRef(false);
  const closingOpen = closing !== null;
  useEffect(() => {
    const nowhere = !document.activeElement || document.activeElement === document.body;
    if (wasClosing.current && !closingOpen && nowhere) { const b = document.getElementById(CLOSE_OPEN_ID); if (b) b.focus(); else focusAsk(); }
    wasClosing.current = closingOpen;
  }, [closingOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (closing?.error) document.getElementById(CLOSE_REASON_ID)?.focus(); }, [closing?.error]);
  const repo = useMemo(() => repos.data?.find((r) => r.id === repoId), [repos.data, repoId]);
  const st = status.data;
  const selected = list.data?.items.find((r) => r.reqId === sel);
  const waiting = turns.filter(isWaiting).length;
  const pendingTurn = sel ? waitingFor(turns, sel) : undefined;
  const shown: 'state' | 'talk' = !sel && turns.length ? 'talk' : view;
  // picking a request also points the composer at its repository, so a follow-up is sent with the pair that belongs together
  const pick = (r: DevRequest) => { setSel(sel === r.reqId ? null : r.reqId); if (sel !== r.reqId && repos.data?.some((x) => x.id === r.repoId)) setRepoId(r.repoId); setView('state'); setShowDiff(false); setClosing(null); };

  return (
    <div className="scrn dev">
      <ScreenHeader title="Dev requests" wide>
        The agent changes code only through a pull request. It writes inside a request's own work tree without asking; opening a request, running the gates, committing, opening the pull request and closing wait for a person; merging happens at the remote.
      </ScreenHeader>

      {info.isLoading && <Loading>Asking the server whether the agent is configured</Loading>}
      {info.isError && <Empty title="The server did not answer" action={<Button onClick={() => info.refetch()}>Try again</Button>}>{errorText(info.error)}</Empty>}
      {info.data && !info.data.enabled && (
        <Empty title="The agent is off, so there are no development requests">
          Requests are opened and carried forward by the agent. Configure a model provider first: <span className="mono">ANTHROPIC_API_KEY</span> or <span className="mono">OPENAI_BASE_URL</span> in <span className="mono">apps/server/.env</span>, or <span className="mono">apps/server/actiongate.providers.json</span>. The Agent screen shows what the server sees.
        </Empty>
      )}
      {info.data?.enabled && cat.isLoading && <Loading>Reading the agent's catalogue</Loading>}
      {info.data?.enabled && cat.isError && <Empty title="The agent's catalogue could not be read" action={<Button onClick={() => cat.refetch()}>Try again</Button>}>{errorText(cat.error)}</Empty>}
      {info.data?.enabled && cat.data && !devOn && (
        <>
          <Note><b>No repository is registered on this server</b>, so the agent's catalogue has no <span className="mono">Dev.*</span> actions and there are no requests to show.</Note>
          <NotRegistered />
        </>
      )}

      {devOn && (
        <>
          <form className="dcomp" data-composer onSubmit={(e) => { e.preventDefault(); run(); }}>
            <select value={repoId} onChange={(e) => setRepoId(e.target.value)} aria-label="Repository" className="inp dcomp-repo">
              {repos.data?.map((r) => <option key={r.id} value={r.id}>{r.id}</option>) ?? <option value="">no repository</option>}
            </select>
            {/* Enter sends · Shift+Enter starts a new line · ignored during IME composition */}
            <textarea ref={askEl} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); run(); } }} rows={1} aria-label="Change request"
              title={busy ? 'A turn is running: the next request can be written, and sent when it ends' : 'Enter sends · Shift+Enter starts a new line'} placeholder={sel ? `Continue ${sel}: what to change next, or "run the gates", "commit", "open the pull request"` : 'What to change, in one or two sentences. The agent proposes Dev.open first'}
              className="inp dcomp-text" />
            <ModelSelect models={models.data} value={model} onChange={pickModel} className="dcomp-model" />
            <Button variant="primary" type="submit" loading={busy} disabled={!model || !repoId}>Ask</Button>
          </form>
          {repos.isError && <Notice label="Dev.repos">{errorText(repos.error)}</Notice>}
          {repo && (
            <div className="dv-repo" aria-label="Registered repository">
              <span className="lbl" title={`What is registered for ${repo.id}`}>Registered</span>
              <span className="kvp"><i>base</i><span className="mono">{repo.base}</span></span>
              <span className="kvp" title={`allow: ${repo.allow.join(', ') || 'nothing'}\ndeny: ${repo.deny.join(', ') || 'nothing'}${repo.protected?.length ? `\nprotected: ${repo.protected.join(', ')}` : ''}`}><i>writable</i><span className="mono">{repo.allow.length} glob{repo.allow.length === 1 ? '' : 's'}</span></span>
              <span className="kvp"><i>gates</i><span className="mono">{repo.gates.length ? repo.gates.join(' · ') : 'none: nothing can be committed'}</span></span>
              <span className="kvp"><i>pull requests</i><span className="mono">{repo.pr}</span></span>
              <span className="kvp"><i>open at once</i><span className="mono">{repo.maxActive}</span></span>
            </div>
          )}

          <div className="dx">
            {/* ── requests ── */}
            <Panel pad={false} className="dx-list" title="Requests" right={<span className="count">{list.data?.total ?? '–'} not closed</span>}>
              {list.isError ? <Empty title="The requests could not be listed" action={<Button onClick={() => list.refetch()}>Try again</Button>}>{errorText(list.error)}</Empty>
                : !list.data ? <Loading>Listing the requests</Loading>
                : list.data.total === 0 ? <Empty title="No request is open">Describe a change above. The agent proposes <span className="mono">Dev.open</span>; once you confirm it, the request appears here with its work tree and its branch.</Empty>
                : list.data.items.map((r) => {
                  const rs = requestStatus(r.status);
                  return (
                    <ListRow key={r.reqId} stacked onClick={() => pick(r)} selected={sel === r.reqId}>
                      <span className="rq-l1"><span className="mono rq-id">{r.reqId}</span><StatusPill tone={rs.tone}>{rs.label}</StatusPill></span>
                      <span className="rq-l3">
                        <span className="rq-pips" role="img" aria-label={listProgress(r).map((p) => `${STEP_RULE[p.id].title}: ${p.done ? 'done' : 'not yet'}`).join(', ')}>
                          {listProgress(r).map((p) => <i key={p.id} data-done={p.done || undefined} title={`${STEP_RULE[p.id].title}: ${p.done ? 'done' : 'not yet'}`} />)}
                        </span>
                        <span className="mono rq-repo">{r.repoId}</span><span className="mono dim">{fmtDT(r.createdAt)}</span>
                        {!r.treeExists && r.status !== 'closed' && <Tag dashed title="The work tree of this request is missing on disk">no work tree</Tag>}
                      </span>
                    </ListRow>
                  );
                })}
            </Panel>

            {/* ── the selected request: its steps, or the conversation ── */}
            <Panel pad={false} className="dx-detail" title={sel ? <span className="mono nd-id">{sel}</span> : turns.length ? 'Conversation' : 'How a request moves'}
              right={<>
                {(sel || turns.length > 0) && (
                  <span className="seg" role="group" aria-label="View">
                    {sel && <button type="button" aria-pressed={shown === 'state'} onClick={() => setView('state')}>Steps</button>}
                    <button type="button" aria-pressed={shown === 'talk'} onClick={() => setView('talk')}>Conversation{waiting > 0 ? <Need n={waiting} label={`card${waiting === 1 ? '' : 's'} waiting for your confirmation`} /> : turns.length ? <span className="n mono"> {turns.length}</span> : null}</button>
                  </span>
                )}
                {sel && selected && !closing && <Button id={CLOSE_OPEN_ID} size="sm" variant="danger" onClick={() => setClosing({ reqId: sel, reason: selected.pr ? 'cleanup after merge' : 'discarded' })} title="Opens the decision: the work tree is removed. Nothing is sent yet">Close request…</Button>}
              </>}>
              <div className="dd">
                {closing && sel === closing.reqId && (
                  <div className="dd-close">
                    <p><b>Close {closing.reqId}?</b> Its work tree is removed{selected?.pr ? '; the branch stays, because a pull request exists' : ' and its branch is deleted: uncommitted and unpublished work is lost'}. The reason is kept with the request.</p>
                    <label className="dc-field"><span className="lbl">Reason <em>· required</em></span><Input id={CLOSE_REASON_ID} autoFocus size="md" value={closing.reason} onChange={(v) => setClosing({ ...closing, reason: v })} maxLength={300} /></label>
                    {closing.error && <p className="cc-err" role="alert">Dev.close failed: {closing.error}</p>}
                    <div className="cc-act">
                      <Button variant="danger" loading={closing.busy} disabled={!closing.reason.trim()} onClick={() => void close()}>Confirm · Close request</Button>
                      <Button disabled={closing.busy} onClick={() => setClosing(null)}>Cancel</Button>
                    </div>
                  </div>
                )}
                {shown === 'talk' ? (
                  <div className="dd-talk">
                    {turns.length === 0 && <Empty title="Nothing asked in this session">Ask above. The agent reads with <span className="mono">Dev.conventions</span>, <span className="mono">Dev.read</span> and <span className="mono">Dev.search</span>, and every command it proposes except <span className="mono">Dev.write</span> stops at a confirmation card here: it runs when you confirm it on the card, once.</Empty>}
                    {turns.map((t) => <TurnView key={t.id} t={t} onText={(v) => setActionText(t.id, v)} onExec={() => void execute(t)} onResume={() => resume(t)} busy={busy} operator={operator} onDismiss={(d) => patch(t.id, (x) => ({ ...x, meta: { ...x.meta, dismissed: d } }))} returnFocus={focusAsk} />)}
                  </div>
                ) : !sel ? (
                  <div className="dd-steps"><p className="dv-lead">Pick a request to see how far it got. Every request moves through the same six steps:</p><StepsExplained gates={repo?.gates} /></div>
                ) : status.isLoading ? <Loading>Reading {sel}</Loading>
                  : status.isError ? <Empty title="The request could not be read" action={<Button onClick={() => status.refetch()}>Try again</Button>}><span className="mono">Dev.status</span> failed: {errorText(status.error)}</Empty>
                  : st ? (
                    <div className="dd-steps">
                      <RequestSteps st={st} pending={pendingTurn?.out?.pendingAction?.name} onTalk={() => setView('talk')}
                        diff={{ open: showDiff, toggle: () => setShowDiff((v) => !v), text: diff.data?.text, loading: diff.isLoading, error: diff.isError ? errorText(diff.error) : undefined }} />
                    </div>
                  ) : null}
              </div>
            </Panel>
          </div>
        </>
      )}
    </div>
  );
}
