/**
 * One agent turn, drawn as lanes: the model proposes | the gate decides | a person confirms | then the host runs it.
 * One row per step the server reported (streamed steps appear as they arrive), then the claims of the answer, each crossing
 * the same gate. Used by the Agent screen and by the Dev screen's conversation; narrower than 1100 px the host's lane
 * folds under the person's, narrower than 720 px the lanes stack (styles/agent.css).
 *
 * Everything drawn comes from the turn: a step's proposal, the gate's verdict and reason code, the observation, the pending
 * action, the claims, and what this browser itself did (the confirmation it sent and when, the result it got back).
 * Where the trace does not say something (which individual check a step passed, what a command will change), nothing is
 * drawn for it: an allowed verdict shows the permission that was checked, a refusal shows its code and the gate's own
 * sentence.
 *
 * Focus (the design system, "focus is not lost when a card changes state"): a card that the turn stops at takes the focus;
 * the card keeps it through confirming, failing and dismissing (ConfirmCard); when the turn ends it goes back to the
 * request input (`returnFocus`). A person who moved the focus somewhere else keeps their place.
 */
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import type { AgentObservation, AgentStep, PendingAction } from '../lib/api';
import { confirmedAt, type Turn } from '../lib/useAgentTurns';
import { go } from '../lib/route';
import { ACTION_CODES, EXEC_CODES } from '../lib/codes';
import { inputEntries, inputValue, rawView, sameInput, viewObservation } from '../lib/observation';
import { asUnchecked, executionOf, restsOnBrowserHistory, turnStatus } from '../lib/turn';
import { middleEllipsis } from '../lib/text';
import { AnswerClaims } from './AnswerClaims';
import { ConfirmCard, type CardState } from './ConfirmCard';
import { pendingRows, turnNotes } from './GuardNotice';
import { Notice } from './States';
import { KindTag, Ref, StatusPill, Tag } from './Tag';
import { GateChecks, VerdictBadge } from './Verdict';
import { Icon } from './Icon';
import { useEntrance } from './useEntrance';
import { fmtTime } from './ui';

export { turnStatus } from '../lib/turn';

/** The four lane titles: the sentence of the product. `lit` lights the person's block (the turn reached a person). */
export function LaneHeads() {
  return (
    <div className="row heads">
      <div className="c c-model h-model"><h3 className="lane-t">The model <b>proposes</b></h3><span className="lane-c">untrusted</span></div>
      <div className="c c-gate h-gate"><h3 className="lane-t">The gate <b>decides</b></h3><span className="lane-c">no model in the verdict</span></div>
      <div className="c c-person h-person"><h3 className="lane-t">A person <b>confirms</b></h3><span className="lane-c">commands only · queries pass</span></div>
      <div className="c c-host h-host"><span className="lbl">then the host runs it</span></div>
    </div>
  );
}

const modelName = (ref?: string) => (ref ? ref.split('::').slice(-1)[0] : '');
const EXEC_ERR: Record<string, string> = {
  INVALID_JSON: 'The input is not a JSON object — nothing was sent.',
  NO_CLIENT_HANDLER: 'This action is meant to run in the browser and the Studio has no handler for it — nothing was run.',
};

/** The request as the person wrote it. A word that carries a hyphen, a dot, a slash, a colon or an underscore is an
 *  identifier more often than not (`mes-sop`, `AP-100`, `Kb.stats`): it is kept on one line instead of breaking at the mark. */
function Words({ text }: { text: string }) {
  return <>{text.split(/(\s+)/).map((w, i) => (w.length <= 40 && /[-_./:]/.test(w) ? <span key={i} className="nb">{w}</span> : w))}</>;
}

function Proposal({ s, kind }: { s: AgentStep; kind?: string }) {
  const a = s.proposal.action!;
  const entries = inputEntries(a.input);
  const cost = `${s.ms} ms to propose and judge${s.usage ? ` · ${s.usage.input} tokens in, ${s.usage.output} out` : ''}`;
  return (
    <div className="c c-model" data-lane="The model proposes">
      <div className="l1"><span className="idx mono" title={cost}>#{s.step}</span><span className="act" title={a.name}>{a.name || '(no name)'}</span><KindTag kind={kind} /><span className="wire" /></div>
      <div className="l2 mono">
        {entries ? entries.map(([k, v]) => { const val = inputValue(v); return <span key={k} className="kv" title={val.full !== val.text ? val.full : undefined}><i>{k}</i> {val.text}</span>; })
          : <span className="none">{a.input === undefined || (a.input && typeof a.input === 'object' && !Array.isArray(a.input)) ? 'no input' : inputValue(a.input).text}</span>}
        {s.proposal.malformed ? <span className="none" title="Entries of the model output that were not shaped like a proposal and were dropped or reshaped before the gate saw it">· {s.proposal.malformed} malformed entr{s.proposal.malformed === 1 ? 'y' : 'ies'} dropped</span> : null}
      </div>
    </div>
  );
}

/** What is known of what the gate checked for an allowed action: the permission (and the scope value) it held against the
 *  principal, and the guard's suspicion when it raised one. */
function allowedChecks(a: NonNullable<AgentStep['proposal']['action']>) {
  const items: { label: string; state?: 'pass' | 'warn'; title?: string }[] = [];
  if (a.permission) items.push({ label: a.scope ? `${a.permission} @ ${a.scope}` : a.permission, title: a.scope ? 'The permission and the scope value the gate checked for this principal' : 'The permission the gate checked for this principal' });
  if (a.guard) items.push({ label: `guard ${a.guard.level}`, state: 'warn', title: a.guard.reasons.join('\n') || 'The input guard marked the input as unusual' });
  return items;
}

/** The result of a step in the host's lane: a title, the observation's reference, a few rows of it, and the way to the rest.
 *  The way says truthfully what it opens: "the whole result" where this browser holds all of it, "the result" where the
 *  server cut it before it was sent (and then how much was cut, on the same line). */
function Outcome({ title, ob, execMs, refused, onRaw, rawOpen, compact, enter, whole, cut, lane }: {
  title: string; ob: AgentObservation; execMs?: number; refused?: boolean; onRaw: () => void; rawOpen: boolean;
  /** the result of a confirmed command: a fixed block at the height of the seal (title, two lines, the link) */ compact?: boolean; enter?: boolean;
  /** nothing of the result is missing from what the link opens */ whole: boolean; /** who cut what, in words (empty when nothing was cut) */ cut: string;
  /** the text the rows are read from (RawView.lane) */ lane: string;
}) {
  const v = viewObservation(lane);
  const entering = useEntrance(!!enter);
  const cutShort = !whole && !!ob.omitted;
  const size = refused ? (ob.code ?? '') : cutShort ? 'cut short' : v.size;
  const noun = whole ? 'the whole result' : 'the result';
  const raw = <button type="button" className="link" aria-expanded={rawOpen} onClick={onRaw} title={cut || undefined}>{rawOpen ? `hide ${noun}` : noun}</button>;
  const note = cutShort ? <span title={cut}>{ob.omitted!.toLocaleString('en-US')} characters cut</span> : null;
  const cls = `o${compact ? ' compact' : ''}${refused ? ' is-refused' : ''}${entering ? ' enter' : ''}`;
  const head = <div className="l1"><span className="o-t">{title}</span><Ref onClick={onRaw} title={`The observation of step ${ob.step}: what an answer may cite`}>obs:{ob.step}</Ref><span className="o-n mono" title={refused && ob.code ? EXEC_CODES[ob.code] : execMs !== undefined ? `the action took ${execMs} ms to run` : undefined}>{size}</span></div>;
  if (compact) {
    const fields = refused || v.shape === 'text' ? (v.text ?? ob.summary)
      : [...v.rows.map((r) => (v.shape === 'object' ? `${r[0]} ${r[1]}` : r.join(' '))), ...(v.more > 0 ? [`+${v.more} more`] : [])].join(' · ');
    return <div className={cls}>{head}<div className="after-m">{fields}</div><div className="after-l">{raw}{note}</div></div>;
  }
  return (
    <div className={cls}>
      {head}
      {refused ? <div className="no-msg mono">{v.text ?? ob.summary}</div>
        : v.shape === 'text' ? <div className={cutShort ? 'l2 clamp one' : 'l2 clamp'}>{v.text}</div> : (
          <table className="mini" aria-label={`Result of ${ob.name}, first rows`}>
            {v.shape === 'array' && v.head.length > 0 && <thead><tr>{v.head.map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>}
            <tbody>{v.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className={v.shape === 'object' && j === 1 ? 'v' : undefined}>{c}</td>)}</tr>)}</tbody>
          </table>
        )}
      <div className="o-more">{!refused && v.more > 0 && <span>+{v.more} more</span>}{raw}{note}</div>
    </div>
  );
}

/** The rows of one step. */
function StepRows({ s, t, last, open, toggle, onText, onExec, onResume, onDismiss, busy, operator, live, cardRef, rowRef, dismissed }: {
  s: AgentStep; t: Turn; /** the last step of the finished trace: the one a pending command belongs to */ last: boolean; open: boolean; toggle: () => void; onText: (v: string) => void; onExec: () => void; onResume: () => void;
  onDismiss?: (dismissed: boolean) => void; busy: boolean; operator?: string | null; /** the turn was seen running by this view */ live: boolean; cardRef: (el: HTMLElement | null) => void; rowRef: (el: HTMLElement | null) => void; dismissed: boolean;
}) {
  // a row rises into place only when it arrived while the turn was streaming; a finished turn opens settled
  const enter = useEntrance(t.running);
  const a = s.proposal.action;
  const o = t.out;
  const pa: PendingAction | null = last && o?.pendingAction && a && !a.rejected && o.pendingAction.name === a.name ? o.pendingAction : null;
  // the observation of a pending command exists on the turn before the resumed result merges it into the trace
  const ob: AgentObservation | undefined = s.observation ?? (pa && t.execObs ? t.execObs : undefined);
  // a command a person confirmed: this browser holds the whole answer of the execute route, not only the summary the model gets
  const ran = executionOf(t, ob);
  const view = ob ? rawView(ob, ran.exec?.result) : null;
  const rowClass = enter ? 'row step enter' : 'row step';
  const raw = open && ob && view ? (
    <div className="row raw">
      <div className="c c-model" /><div className="c c-gate" />
      <div className="c c-ans">
        <p className="cap">
          obs:{ob.step} · {ob.name}{ob.input !== undefined ? ` · input ${inputValue(ob.input, 300).text}` : ''}{s.execMs !== undefined ? ` · ran in ${s.execMs} ms` : ''}
          {' · '}{ran.exec ? 'the whole result, as the server returned it to this browser' : view.whole ? 'the whole result, as the server sent it' : 'the result as the server sent it'}{view.cut ? ` · ${view.cut}` : ''}
        </p>
        <pre className="well" tabIndex={0}>{view.text}</pre>
      </div>
    </div>
  ) : null;

  if (!a) return null; // a step without an action is the answer: its claims are drawn by the caller

  // ── refused: the wire ends on the gate, and the lanes behind it are hatched ──
  if (a.rejected || ob?.rejected) {
    const code = a.code ?? ob?.code;
    return (
      <div ref={rowRef} className={rowClass} data-v="refuse">
        <Proposal s={s} kind={a.kind} />
        <div className="c c-gate" data-lane="The gate decides">
          <span className="gw" /><span title={code ? ACTION_CODES[code] : undefined}><VerdictBadge verdict="refused" code={code} /></span>
          {a.permission && code === 'DENIED' ? <GateChecks items={[{ label: a.scope ? `${a.permission} @ ${a.scope}` : a.permission, state: 'fail', title: 'The permission this principal does not hold' }]} /> : null}
          {a.guard ? <GateChecks items={[{ label: `guard ${a.guard.level}`, state: 'fail', title: a.guard.reasons.join('\n') }]} /> : null}
        </div>
        <div className="c c-void" data-lane="Nothing ran"><div className="void-in">
          <div className="l1"><span className="o-t">{a.kind === 'command' ? 'No card · nothing ran' : 'Nothing ran'}</span>{ob ? <Ref title={`The refusal is observation ${ob.step}: it went back to the model`}>obs:{ob.step}</Ref> : null}<span className="o-n">the refusal went back to the model</span></div>
          <div className="no-msg mono">{ob?.summary ?? a.reason ?? 'refused'}</div>
        </div></div>
      </div>
    );
  }

  const isCommand = a.kind !== 'query';
  const auto = !!(s.auto || ob?.auto);

  // ── a query, or a sandboxed command that ran without a person: it passes the person's lane ──
  if (!isCommand || auto) {
    return (
      <>
        <div ref={rowRef} className={rowClass} data-v="allow">
          <Proposal s={s} kind={a.kind} />
          <div className="c c-gate" data-lane="The gate decides"><span className="gw" /><VerdictBadge verdict="allowed" /><GateChecks items={allowedChecks(a)} />{auto ? <span className="vd-cap dim">sandboxed · no person asked</span> : null}</div>
          <div className="c c-person pass" data-lane="A person"><span className="pass-l"><span>{auto ? 'Ran without a person' : 'No person needed'}</span></span></div>
          <div className="c c-host" data-lane={ob ? 'The host ran it' : 'The host'}>
            {ob ? <span className="wire in" style={ob.ok ? undefined : { color: 'var(--refuse-line)' }} /> : <span />}
            {ob && view ? <Outcome title={ob.ok ? 'Ran at once' : ob.code === 'ABANDONED' ? 'Outcome unknown' : 'Failed'} ob={ob} execMs={s.execMs} refused={!ob.ok} onRaw={toggle} rawOpen={open} whole={view.whole} cut={view.cut} lane={view.lane} />
              : <div className="o"><span className="wait-n">Not started</span></div>}
          </div>
        </div>
        {raw}
      </>
    );
  }

  // ── a command: it stops at the person ──
  const state: CardState | null = ob ? (ob.ok ? 'confirmed' : 'failed') : pa ? (t.executing ? 'running' : dismissed ? 'dismissed' : 'pending') : null;
  const inputText = ob ? JSON.stringify(ob.input ?? {}, null, 1) : pa ? t.actionText : JSON.stringify(a.input ?? {}, null, 1);
  // A card whose input a person changed says so: what runs is then the person's, not the model's. It is said only where the
  // proposal's own input is known to compare with (a text that is not JSON differs from any proposal)
  const sent: unknown = ob ? ob.input ?? {} : pa ? (() => { try { return JSON.parse(t.actionText) as unknown; } catch { return undefined; } })() : a.input;
  const edited = a.input !== undefined && (ob || pa) ? !sameInput(sent, a.input) : false;
  // What the person is shown besides the input (docs/HOST_CONTRACT.md, the confirmation card): what the gate checked, that the
  // model proposed it and after reading what, and the person's own request. Once the turn moved on, the pending action is
  // gone: what remains of the gate's check is what the step recorded
  const rows = pa ? pendingRows(pa) : [];
  const desc = rows.find((r) => r.key === 'desc')?.text;
  const checked = pa ? rows.find((r) => r.key === 'checked')?.text : a.permission ? (a.scope ? `permission ${a.permission} on scope value ${a.scope}` : `permission ${a.permission}`) : undefined;
  const after = rows.find((r) => r.key === 'proposed')?.text;
  const facts = [
    ...(checked ? [{ label: 'Checked', text: checked }] : []),
    { label: 'Proposed', text: `by the model${after ? `, ${after}` : ''}${edited ? ` · input edited by ${operator ?? 'a person'}` : ''}` },
    { label: 'Asked', text: `“${t.request.length > 160 ? `${t.request.slice(0, 158)}…` : t.request}”` },
  ];
  const scopeField = pa?.scope?.field;
  // the gate's verdict stays what it was (needs confirm); the line under it follows what the person then did
  const caption = state === 'pending' || (!state && t.running) ? 'allowed · waits for a person' : state === 'dismissed' ? 'allowed · dismissed' : state ? 'allowed · a person confirmed' : 'allowed · no card was shown';
  // when this browser sent the confirmation: of the execution in flight, or of the one this observation records
  const at = state === 'running' ? confirmedAt(t, t.executions.length) : ob ? confirmedAt(t, ran.index) : undefined;
  return (
    <>
      <div ref={rowRef} className={rowClass} data-v="confirm">
        <Proposal s={s} kind={a.kind} />
        <div className="c c-gate" data-lane="The gate decides">
          <span className="gw" /><span className="gw fwd" /><VerdictBadge verdict="needs-confirm" /><GateChecks items={allowedChecks(a)} />
          <span className="vd-cap dim" data-gate-caption>{caption}</span>
        </div>
        <div className="c c-person has-card" data-lane="A person confirms">
          <span className="wire in" />
          {state ? (
            <ConfirmCard state={state} name={a.name ?? ''} kind={a.kind} desc={desc} guard={pa?.guard ?? a.guard} inputText={inputText} onInputText={state === 'pending' ? onText : undefined} edited={edited} scopeField={scopeField}
              facts={facts} note={state === 'pending' || state === 'running' ? pa?.note : undefined}
              error={state === 'failed' ? ob?.summary : pa && t.execErr ? (EXEC_ERR[t.execErr] ?? t.execErr) : undefined}
              who={operator ?? undefined} at={at} busy={busy} onConfirm={onExec} onDismiss={onDismiss ? () => onDismiss(true) : undefined} onRestore={onDismiss ? () => onDismiss(false) : undefined}
              onContinue={pa && t.execObs && !t.running && !t.continuing ? onResume : undefined} enter={live && state === 'pending'} cardRef={state === 'pending' ? cardRef : undefined} />
          ) : (
            <div className="o"><span className="wait-n">{t.running ? <><span className="spin" aria-hidden="true" />The card is on its way</> : 'No card · the turn ended before this could start'}</span></div>
          )}
          {ob ? <span className="wire tail" style={ob.ok ? undefined : { color: 'var(--refuse-line)' }} /> : null}
        </div>
        <div className="c c-host end" data-lane="The host">
          {ob ? <span className="wire in" style={ob.ok ? undefined : { color: 'var(--refuse-line)' }} /> : <span />}
          {ob && view ? <Outcome title={ob.ok ? 'Executed' : ob.code === 'ABANDONED' ? 'Outcome unknown' : 'Failed'} ob={ob} execMs={s.execMs} refused={!ob.ok} onRaw={toggle} rawOpen={open} compact enter={live} whole={view.whole} cut={view.cut} lane={view.lane} />
            : <div className={state ? 'o at-seal' : 'o'}><span className="wait-n">{state === 'running' ? <><span className="spin" aria-hidden="true" />Executing</> : state === 'dismissed' || !state ? 'Nothing ran' : 'Nothing has run yet'}</span></div>}
        </div>
      </div>
      {raw}
    </>
  );
}

export interface TurnViewProps {
  t: Turn;
  /** The person edited the input on the confirmation card */
  onText: (v: string) => void;
  /** The person confirmed on the card: execute the pending command with the card's input. Nothing else asks */
  onExec: () => void;
  /** Feed the recorded execution back to the model again (only needed when the turn stopped after it) */
  onResume: () => void;
  /** Another operation of this conversation is in flight */
  busy: boolean;
  /** The person declined (true) or took that back (false). Without it the card offers no Dismiss */
  onDismiss?: (dismissed: boolean) => void;
  /** Who confirms in this Studio (the server's operator), for the seal */
  operator?: string | null;
  /** Puts the focus back on the request input. Called when the turn ends, if the focus was on one of its cards or nowhere */
  returnFocus?: () => void;
}

export function TurnView({ t, onText, onExec, onResume, busy, onDismiss, operator, returnFocus }: TurnViewProps) {
  const [open, setOpen] = useState<Record<number, boolean>>({});
  const [claimsOpen, setClaimsOpen] = useState<Record<number, boolean>>({});
  const o = t.out;
  const dismissed = t.meta?.dismissed === true;
  const live = useRef(t.running);
  if (t.running) live.current = true;
  // the finished trace, then whatever is streaming in. The core records a pending command as the last step of its trace; a
  // result that carries a pending action and no step for it still gets its card, drawn from the pending action alone
  const lastTraced = o?.trace[o.trace.length - 1]?.proposal.action;
  const pa0 = o?.pendingAction;
  const orphan: AgentStep[] = o && pa0 && !(lastTraced && !lastTraced.rejected && lastTraced.name === pa0.name)
    ? [{ step: o.trace.reduce((m, x) => Math.max(m, x.step), 0) + 1, proposal: { claims: 0, action: { name: pa0.name, kind: 'command', input: pa0.input, permission: pa0.permission, scope: pa0.scope?.value, guard: pa0.guard } }, answer: null, dropped: [], retrieved: [], ms: 0 }]
    : [];
  const trace: AgentStep[] = o ? [...o.trace, ...orphan] : [];
  const steps: AgentStep[] = o ? [...trace, ...t.live] : t.live;
  const st = turnStatus(t, dismissed);
  const totalMs = steps.reduce((m, s) => m + (s.ms || 0) + (s.execMs || 0), 0);
  const refsOf = (ev: string) => [...ev.matchAll(/#(\d+)/g)].map((m) => Number(m[1])).filter((n) => steps.some((s) => s.step === n));
  const rowEls = useRef<Record<number, HTMLElement | null>>({});
  const openStep = (n: number) => { setOpen((x) => ({ ...x, [n]: true })); rowEls.current[n]?.scrollIntoView({ block: 'nearest' }); };
  // lit only in a turn that reached a person: a command stopped at the card, whatever the person then did
  const reached = steps.some((s) => { const a = s.proposal.action; return !!a && !a.rejected && a.kind !== 'query' && !s.auto && !s.observation?.rejected; });

  // ── focus ──
  const sectionEl = useRef<HTMLElement | null>(null);
  const cardEl = useRef<HTMLElement | null>(null);
  /** the focus is on a card of this turn (the one a person just acted on) */
  const onOwnCard = (at: Element | null) => !!at && !!sectionEl.current?.contains(at) && !!at.closest('.cc');
  // when the turn stops at a card, the card takes the focus: from nowhere, from the request input unless the person is
  // already typing the next request there, and from the card they confirmed before it
  const pendingKey = o?.status === 'needs-confirm' && !t.execObs && !t.executing && !dismissed ? `${t.id}:${trace.length}` : '';
  const prevKey = useRef(pendingKey);
  useEffect(() => {
    if (pendingKey && pendingKey !== prevKey.current) {
      const at = document.activeElement;
      const typing = at instanceof HTMLTextAreaElement && at.value.trim() !== '';
      if (!at || at === document.body || onOwnCard(at) || (!typing && !!at.closest('[data-composer]'))) cardEl.current?.focus({ preventScroll: true });
    }
    prevKey.current = pendingKey;
  }, [pendingKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // when the turn ends (not at a card, and not with an execution that still has to be fed back), the focus returns to the
  // request input, unless the person put it somewhere else meanwhile
  const working = t.running || t.executing;
  const wasWorking = useRef(working);
  useEffect(() => {
    if (wasWorking.current && !working && !pendingKey && !t.execObs && sectionEl.current?.offsetParent) {
      const at = document.activeElement;
      if (!at || at === document.body || onOwnCard(at)) returnFocus?.();
    }
    wasWorking.current = working;
  }, [working, pendingKey, t.execObs]); // eslint-disable-line react-hooks/exhaustive-deps

  // the server's own sentence already says which budget ended the turn
  const notes = o ? turnNotes(o).filter((n) => !(o.status === 'budget' && o.error && n.startsWith('stopped by the'))) : [];
  const evidence = steps[0]?.retrieved ?? [];
  const nextStep = (steps[steps.length - 1]?.step ?? 0) + 1;
  // what the turn cost, one figure per item: each stays whole on its line
  const meta = o
    ? [modelName(o.model), `${o.trace.length} step${o.trace.length === 1 ? '' : 's'}`, `${(totalMs / 1000).toFixed(1)}s`, `tokens ${o.usage.input}/${o.usage.output}`]
    : [modelName(t.model), `${t.live.length} step${t.live.length === 1 ? '' : 's'}`];
  const failure = t.error && t.error !== 'stopped' ? t.error : o && (o.status === 'error' || o.status === 'rejected') ? o.error : undefined;

  return (
    <section ref={sectionEl} className="turn" data-person={reached ? 'lit' : 'none'} data-status={o?.status ?? (t.running ? 'running' : 'error')} aria-label={`Agent turn: ${t.request}`}>
      <header className="t-req">
        <span className="t-time mono">{fmtTime(t.at)}</span>
        <p className="t-text"><Words text={t.request} /></p>
        <StatusPill tone={st.tone} icon={st.icon}>{st.label}</StatusPill>
        <span className="t-meta mono" title={o?.model ?? t.model}>{meta.filter(Boolean).map((m, i) => <span key={i}>{m}</span>)}</span>
      </header>
      <p className="sr" role="status" aria-live="polite">{st.say}</p>
      <LaneHeads />
      {steps.map((s, i) => {
        // a pending command belongs to the last step of the finished trace, also while the resumed turn streams new steps after it
        const lastOfTrace = !!o && i === trace.length - 1;
        const isLast = i === steps.length - 1 && !!o && !t.running;
        // the result's own answer is the last step's, and it is the one the server marks when the turn continued from
        // browser-held history; an earlier step keeps what the trace recorded for it
        const fromResult = isLast && !!o && (!!o.answer?.length || o.droppedClaims.length > 0 || !(s.answer?.length || s.dropped.length));
        // …and the trace's copy carries no mark. A step made after a result came back from this browser is drawn the way the
        // server marked it when it was the last: kept · unchecked. It never turns into accepted because the turn moved on
        const answer = fromResult ? o!.answer : restsOnBrowserHistory(t, trace, i) ? asUnchecked(s.answer) : s.answer;
        const dropped = fromResult ? o!.droppedClaims : s.dropped;
        const hasClaims = (answer?.length ?? 0) + dropped.length > 0;
        const a = s.proposal.action;
        const unreadable = !a && !hasClaims && (s.proposal.meta?.format === 'failed' || (s.proposal.malformed ?? 0) > 0);
        return (
          <Fragment key={i}>
            <StepRows s={s} t={t} last={lastOfTrace} open={!!open[s.step]} toggle={() => setOpen((x) => ({ ...x, [s.step]: !x[s.step] }))} onText={onText} onExec={onExec} onResume={onResume}
              onDismiss={onDismiss} busy={busy} operator={operator} live={live.current} cardRef={(el) => { cardEl.current = el; }} rowRef={(el) => { rowEls.current[s.step] = el; }} dismissed={dismissed} />
            {unreadable ? (
              <div className="row plain" data-v="none">
                <div className="c c-model" data-lane="The model"><span className="idx mono">#{s.step}</span><span>The response could not be read as a proposal{s.proposal.meta?.note ? `: ${s.proposal.meta.note}` : ''}</span></div>
                <div className="c c-gate" data-lane="The gate"><VerdictBadge verdict="none" /></div>
                <div className="c c-ans"><span /><span className="lbl">Not an answer · retry</span></div>
              </div>
            ) : (!a || hasClaims) ? (
              <AnswerClaims answer={answer} answerRequiresConfirm={fromResult ? o!.answerRequiresConfirm : !!answer?.some((c) => c.requiresConfirm)} dropped={dropped} step={s.step}
                final={!a && (isLast || t.running)} error={isLast && !a ? o?.error : undefined} refsOf={refsOf} onOpenStep={openStep} enter={t.running}
                collapsed={!isLast && !t.running && !claimsOpen[s.step]} onToggle={!isLast && !t.running ? () => setClaimsOpen((x) => ({ ...x, [s.step]: !x[s.step] })) : undefined} />
            ) : null}
          </Fragment>
        );
      })}
      {t.running && (
        <div className="row running">
          <div className="c c-model"><span className="dots3" aria-hidden="true"><i /><i /><i /></span><span>step {nextStep} · the model is proposing</span></div>
          <div className="c c-gate" />
        </div>
      )}
      {!t.running && steps.length === 0 && !failure && (
        <div className="row plain"><div className="c c-model"><span>No step was recorded for this turn.</span></div><div className="c c-gate" /></div>
      )}
      {(st.next || notes.length > 0 || failure || evidence.length > 0 || (o?.status === 'budget' && o.error)) && (
        <footer className="t-foot">
          {failure ? <Notice label={t.error ? 'Turn failed' : o?.status === 'rejected' ? 'Rejected' : 'Error'}>{failure}</Notice> : null}
          {st.next ? <div className="t-note t-next" data-turn-next>{st.next}</div> : null}
          {o?.status === 'budget' && o.error ? <div className="t-note" data-turn-end>{o.error}</div> : null}
          {notes.map((n) => <div key={n} className="t-note" data-turn-note>{n}</div>)}
          {evidence.length > 0 && (
            <div className="t-ev">
              <span title="Knowledge nodes retrieved for this request and shown to the model. Retrieval changes what the model sees, never whether a claim is accepted">evidence shown to the model</span>
              {evidence.slice(0, 5).map((id) => <Ref key={id} onClick={() => go('nodes', id)} title={`Open in Nodes: ${id}`}>{middleEllipsis(id.split('/').slice(-1)[0], 36)}</Ref>)}
              {evidence.length > 5 && <span>+{evidence.length - 5}</span>}
            </div>
          )}
        </footer>
      )}
    </section>
  );
}

/** Nothing asked yet: the lanes, with each actor's part written in its lane. `request` is where the request will stand.
 *  What is said of the gate here is what the repository README says of it ("How a turn works", "What it is not"): it
 *  judges by fixed, lexical rules, and it is not a fact checker. */
export function LanesExplained({ request, actions }: { request?: ReactNode; /** how many actions the catalogue holds, when known */ actions?: number }) {
  return (
    <section className="turn turn-idle" data-person="none" aria-label="How a turn is drawn">
      {request ? <header className="t-req">{request}</header> : null}
      <LaneHeads />
      <div className="row explain">
        <div className="c c-model" data-lane="The model proposes">
          <p>Reads the request and proposes <b>one action per step</b> from the closed catalogue{actions ? <> ({actions} actions)</> : null}, or the claims of an answer.</p>
          <p>Nothing it writes runs, and nothing it says is shown as an answer, until it has crossed the gate.</p>
          <div className="eg"><span className="lbl">An action is one of two kinds</span><span><KindTag kind="query" /> reads</span><span><KindTag kind="command" /> changes something</span></div>
        </div>
        <div className="c c-gate" data-lane="The gate decides">
          <p><b>Code, not a model.</b> An action is refused when it is not in the catalogue, when its input does not match the declaration, or when this operator does not hold the permission. A refusal carries its reason code.</p>
          <p><b>Fixed rules, not proof.</b> A claim is judged by what it cites. A step&apos;s result must hold the claim&apos;s numbers, dates, statuses and codes. A verified node must share words with it: numbers and meaning are not compared. The gate is not a fact checker.</p>
          <div className="eg"><span className="lbl">Its verdicts on an action</span><VerdictBadge verdict="allowed" /><VerdictBadge verdict="needs-confirm" /><VerdictBadge verdict="refused" code="ITS CODE" /></div>
          <div className="eg"><span className="lbl">And on a claim</span><VerdictBadge verdict="accepted" /><VerdictBadge verdict="kept" /><VerdictBadge verdict="dropped" code="ITS CODE" /></div>
        </div>
        <div className="c c-person" data-lane="A person confirms">
          <p><b>A query passes</b> without you.</p>
          <p><b>A command stops here</b> as a confirmation card: what will run, with which input, and what the gate checked. It runs only when you confirm it on the card, once.</p>
          <p>A claim that is kept unchecked is framed like the card: the gate could not settle it, so it needs a human check. Promotion to VERIFIED is not in the catalogue: a person does that on the Nodes screen.</p>
          <div className="eg"><span className="lbl">Orange is a person</span><span><Tag tone="person">a frame</Tag> waits for one</span><span><span className="seal seal-sm"><Icon name="check" size={11} />a fill</span> is one who decided</span></div>
        </div>
        <div className="c c-host" data-lane="Then the host runs it">
          <p>The Studio server runs what passed: a query at once, a command after your confirmation.</p>
          <p>Each result returns to the model as an observation, <span className="obs">obs:1</span>, which an answer may then cite.</p>
        </div>
      </div>
    </section>
  );
}
