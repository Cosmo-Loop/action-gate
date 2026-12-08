/**
 * DecisionCard — where a person decides about one knowledge node: promote it to VERIFIED, reject a draft, withdraw a
 * verification. It is the Nodes screen's counterpart of the confirmation card and is drawn in the same language: an orange
 * frame while the node waits for a person or a decision of theirs is open, an orange seal once a person promoted it, with
 * who and when.
 *
 * A decision takes two steps. The first button opens it and takes a copy of the node as shown (lib/review.ts, snapshotOf);
 * the card then states what is decided, about which text (its fingerprint), under whose name, and what follows; the second
 * button sends it. If the node on screen changes in between, the card says so and sends nothing until it is opened again.
 *
 * The card is two parts so that the two steps can be tested by really clicking them, without a browser: DecisionView draws
 * one state and holds no state of its own (every button's handler is a prop or a dispatch), decisionReduce is how the state
 * moves, and DecisionCard joins the two and looks after the keyboard focus: after every change of step or standing the focus
 * is on the card, or on the field the step asks for, never lost to the page.
 *
 * Everything shown comes from the node: who verified or rejected it and when are its own fields, and are left out where
 * the node does not carry them.
 */
import { useEffect, useReducer, useRef, useState, type ReactNode, type Ref } from 'react';
import type { NodeDetail } from '../lib/api';
import type { PromoteTarget } from '../lib/confirm';
import { EFFECTS, NOTE_MAX, REASON_MIN, WAIT_LABEL, actionsOf, reasonOk, shortPrint, snapshotOf, snapshotOutdated, sourceRef, standingOf, waitsForPerson, type Standing } from '../lib/review';
import { Button } from './Button';
import { FieldMessage, Input, Textarea } from './Field';
import { GRADE_HOW, GradeBadge } from './Grade';
import { Icon } from './Icon';
import { fmtDT } from './ui';

export type DecisionMode = 'idle' | 'promote' | 'reject' | 'withdraw';
export const DECISION_STATUS: Record<Standing['kind'], string> = {
  pending: `Waits for a person · ${WAIT_LABEL.pending}`, reverify: `Waits for a person · ${WAIT_LABEL.reverify}`, open: 'A person may promote it',
  verified: 'Verified by a person', rejected: 'Rejected by a person', stale: 'Stale · its source is gone',
};
export const PROMOTE_LABEL = 'Promote to VERIFIED';

/** The step the card is at, the copy of the node the step was opened on, and what was typed. */
export interface DecisionState { mode: DecisionMode; snap: PromoteTarget | null; note: string; reason: string }
export type DecisionAction = { t: 'open'; mode: DecisionMode; snap: PromoteTarget | null } | { t: 'cancel' } | { t: 'note'; v: string } | { t: 'reason'; v: string };
export const decisionStart = (mode: DecisionMode = 'idle', node?: NodeDetail): DecisionState =>
  ({ mode, snap: node && (mode === 'promote' || mode === 'withdraw') ? snapshotOf(node) : null, note: '', reason: '' });
export function decisionReduce(s: DecisionState, a: DecisionAction): DecisionState {
  switch (a.t) {
    case 'open': return { mode: a.mode, snap: a.snap, note: '', reason: '' };
    case 'cancel': return { mode: 'idle', snap: null, note: '', reason: '' };
    case 'note': return { ...s, note: a.v };
    case 'reason': return { ...s, reason: a.v };
  }
}
/** A step that no longer applies to the node (it was promoted, rejected or withdrawn meanwhile) is the first one again. */
export const stepOf = (mode: DecisionMode, can: ReturnType<typeof actionsOf>): DecisionMode =>
  ((mode === 'promote' && !can.promote) || (mode === 'reject' && !can.reject) || (mode === 'withdraw' && !can.withdraw) ? 'idle' : mode);

export interface DecisionCardProps {
  node: NodeDetail;
  /** The server's operator: the name a promotion is recorded under */
  operator?: string | null;
  /** A request of this card is in flight */
  busy?: boolean;
  /** Sends the promotion of exactly the copy the card showed */
  onPromote: (snap: PromoteTarget) => void;
  onReject: (note: string) => void;
  onUnreject: () => void;
  onWithdraw: (snap: PromoteTarget, reason: string) => void;
  /** The node was promoted a moment ago, in this session: the seal rises into place, once */
  enter?: boolean;
  /** For tests and specimens: the step the card opens in */
  initialMode?: DecisionMode;
}
export interface DecisionViewProps extends Omit<DecisionCardProps, 'enter' | 'initialMode'> {
  state: DecisionState; dispatch: (a: DecisionAction) => void; entering?: boolean; cardRef?: Ref<HTMLElement>;
}

const Effects = ({ lines }: { lines: readonly string[] }) => <ul className="dc-fx">{lines.map((l) => <li key={l}>{l}</li>)}</ul>;
const Fact = ({ label, children }: { label: string; children: ReactNode }) => <div className="contents"><dt>{label}</dt><dd>{children}</dd></div>;

/** One state of the card. No state of its own: what a button does is a prop or a dispatch. */
export function DecisionView({ node, operator, busy, onPromote, onReject, onUnreject, onWithdraw, state, dispatch, entering, cardRef }: DecisionViewProps) {
  const standing = standingOf(node);
  const can = actionsOf(node);
  const { snap, note, reason } = state;
  const step = stepOf(state.mode, can);
  const open = (m: DecisionMode) => dispatch({ t: 'open', mode: m, snap: m === 'promote' || m === 'withdraw' ? snapshotOf(node) : null });
  const cancel = () => dispatch({ t: 'cancel' });
  const setNote = (v: string) => dispatch({ t: 'note', v }); const setReason = (v: string) => dispatch({ t: 'reason', v });
  const outdated = !!snap && snapshotOutdated(snap, node);
  const waits = waitsForPerson(standing);
  // an open step is a decision of a person that waits for its second click: framed like a node that waits, whichever step it is
  const state_ = step !== 'idle' ? 'pending' : standing.kind === 'verified' ? 'confirmed' : standing.kind === 'rejected' || standing.kind === 'stale' ? 'dismissed' : waits ? 'pending' : 'idle';
  const who = operator || 'the server\'s operator';
  const src = sourceRef(node.provenance);

  return (
    <article ref={cardRef} tabIndex={-1} className={entering ? 'cc dc enter' : 'cc dc'} data-state={state_} data-standing={standing.kind} data-step={step} aria-label={`Decision, ${node.id}: ${DECISION_STATUS[standing.kind]}`}>
      <header className="cc-h">
        <span className="cc-st"><i className="cc-ring" />{step === 'promote' ? 'Your decision · promote' : step === 'reject' ? 'Your decision · reject' : step === 'withdraw' ? 'Your decision · withdraw' : DECISION_STATUS[standing.kind]}</span>
        <span className="cc-what dc-move">
          {step === 'promote' && snap ? <><GradeBadge grade={snap.grade ?? node.grade} /><Icon name="right" size={12} /><GradeBadge grade="VERIFIED" /></>
            : step === 'withdraw' && standing.kind === 'verified' && standing.was ? <><GradeBadge grade="VERIFIED" /><Icon name="right" size={12} /><GradeBadge grade={standing.was} /></>
            : <GradeBadge grade={node.grade} />}
        </span>
      </header>

      {step === 'idle' && (
        <>
          <div className="cc-b">
            {standing.kind === 'pending' && <p className="cc-d"><b>{node.grade === 'DRAFT' ? 'A model wrote it' : 'It was observed'}</b> from <span className="mono">{src}</span>. Nobody has reviewed it, and no answer can cite it: the citation gate accepts VERIFIED nodes only.</p>}
            {standing.kind === 'reverify' && <p className="cc-d"><b>Its source changed</b> after {standing.previousBy ? <><span className="mono">{standing.previousBy}</span> verified it</> : 'it was verified'}{standing.previousAt ? <> on <span className="mono">{fmtDT(standing.previousAt)}</span></> : null}. The verification did not carry over to the new text: it is {node.grade} again until a person promotes it.</p>}
            {standing.kind === 'open' && <p className="cc-d"><b>{node.grade === 'DICTIONARY' ? 'A deterministic parser wrote it' : `Its grade is ${node.grade}`}</b> from <span className="mono">{src}</span>. Nobody has to act. No answer can cite it unless a person promotes it: the citation gate accepts VERIFIED nodes only.</p>}
            {standing.kind === 'verified' && (
              <p className="cc-d">Answers may cite it, and ingest cannot overwrite it.{standing.was ? <> Before the promotion it was <span className="mono">{standing.was}</span>{standing.method ? <> ({GRADE_HOW[standing.was] ?? standing.method})</> : null}.</> : <> It was written VERIFIED by hand: no earlier grade is recorded, so the verification cannot be withdrawn here.</>}{node.stale ? ' Its source is gone, so it is stale: neither retrieved nor cited while it is.' : ''}</p>
            )}
            {standing.kind === 'rejected' && <p className="cc-d">{standing.note ? <><b>Note:</b> {standing.note}</> : 'No note was given.'} It is out of the review queue. When its source changes it returns as a new draft.</p>}
            {standing.kind === 'stale' && <p className="cc-d">Its source no longer produces it. A stale node is kept, is neither retrieved nor cited, and cannot be promoted. The Stale queue deletes stale nodes; if the source comes back, the next run writes it again.</p>}
          </div>
          {(standing.kind === 'verified' || standing.kind === 'rejected' || can.promote || can.reject || can.unreject || can.withdraw) && <footer className="cc-foot">
            <div className="cc-act">
              {standing.kind === 'verified' && <span className="seal"><Icon name="check" size={13} />Verified{standing.by ? <span className="mono">{standing.by}</span> : null}{standing.at ? <span className="mono">{fmtDT(standing.at)}</span> : null}</span>}
              {standing.kind === 'rejected' && (standing.by || standing.at) ? <span className="dc-by mono">{[standing.by, standing.at ? fmtDT(standing.at) : ''].filter(Boolean).join(' · ')}</span> : null}
              {can.promote && <Button variant={waits ? 'review' : 'secondary'} disabled={busy} onClick={() => open('promote')} title="Opens the decision: what is promoted, under whose name, and what follows. Nothing is sent yet">{PROMOTE_LABEL}…</Button>}
              {can.reject && <Button variant="danger" disabled={busy} onClick={() => open('reject')} title="Opens the decision: a wrong draft leaves the review queue, with your note. Nothing is sent yet">Reject…</Button>}
              {can.unreject && <Button disabled={busy} onClick={onUnreject} title={EFFECTS.unreject[0]}>Unreject</Button>}
              {can.withdraw && <Button disabled={busy} onClick={() => open('withdraw')} title="Opens the decision: the node returns to the grade it had. A reason is required. Nothing is sent yet">Withdraw verification…</Button>}
            </div>
          </footer>}
        </>
      )}

      {step === 'promote' && snap && (
        <>
          <div className="cc-b">
            <dl className="cc-m">
              <Fact label="Node"><b className="mono">{snap.id}</b> {snap.title ? <>“{snap.title}”</> : '(no title)'}</Fact>
              <Fact label="Becomes"><span className="mono">{snap.grade} → VERIFIED</span> · {snap.type} · {snap.tier}</Fact>
              <Fact label="Source"><span className="mono">{sourceRef(snap.provenance)}</span>{snap.provenance?.method ? ` (${snap.provenance.method})` : ''}</Fact>
              <Fact label="Text"><span className="mono" title={snap.fingerprint}>{shortPrint(snap.fingerprint)}</span> the fingerprint of the text shown above; it is sent with the promotion</Fact>
              <Fact label="As"><span className="mono">{who}</span></Fact>
            </dl>
            <Effects lines={EFFECTS.promote} />
            {outdated && <p className="cc-err" role="alert">The node changed after this decision was opened. Nothing can be sent: read the text above again, then open the decision again.</p>}
            {!snap.fingerprint && <p className="cc-err" role="alert">The node has no fingerprint, so the promotion cannot be bound to what is shown. Reload it and review again.</p>}
          </div>
          <footer className="cc-foot">
            <div className="cc-act">
              <Button variant="decide" loading={busy} disabled={outdated || !snap.fingerprint} onClick={() => onPromote(snap)}>Confirm · {PROMOTE_LABEL}</Button>
              <Button disabled={busy} onClick={cancel}>Cancel</Button>
              <span className="cc-after">Undo later with Withdraw verification (a reason is required).</span>
            </div>
          </footer>
        </>
      )}

      {step === 'reject' && (
        <>
          <div className="cc-b">
            <label className="dc-field"><span className="lbl">Note <em>· optional, stored with the node</em></span>
              <Textarea value={note} onChange={setNote} rows={2} maxLength={NOTE_MAX} placeholder="What is wrong with it: a wrong rule, a guess, a duplicate…" />
            </label>
            <Effects lines={EFFECTS.reject} />
          </div>
          <footer className="cc-foot">
            <div className="cc-act">
              <Button variant="danger" loading={busy} onClick={() => onReject(note.trim())}>Confirm · Reject this draft</Button>
              <Button disabled={busy} onClick={cancel}>Cancel</Button>
            </div>
          </footer>
        </>
      )}

      {step === 'withdraw' && snap && (
        <>
          <div className="cc-b">
            <label className="dc-field"><span className="lbl">Reason <em>· required, stored with the node</em></span>
              <Input size="md" value={reason} onChange={setReason} maxLength={NOTE_MAX} invalid={reason.length > 0 && !reasonOk(reason)} placeholder="Why this node should not be cited as fact" />
            </label>
            {reason.length > 0 && !reasonOk(reason) && <FieldMessage>A reason of at least {REASON_MIN} characters is required.</FieldMessage>}
            <Effects lines={EFFECTS.withdraw} />
            {outdated && <p className="cc-err" role="alert">The node changed after this decision was opened. Nothing can be sent: open the decision again.</p>}
          </div>
          <footer className="cc-foot">
            <div className="cc-act">
              <Button variant="danger" loading={busy} disabled={outdated || !reasonOk(reason)} onClick={() => onWithdraw(snap, reason)}>Confirm · Withdraw verification</Button>
              <Button disabled={busy} onClick={cancel}>Cancel</Button>
            </div>
          </footer>
        </>
      )}
    </article>
  );
}

export function DecisionCard({ node, enter, initialMode = 'idle', ...rest }: DecisionCardProps) {
  const [state, dispatch] = useReducer(decisionReduce, undefined, () => decisionStart(initialMode, node));
  // the seal rises into place once, when the promotion of this session arrives (the card stays mounted through the decision,
  // so that it can take the focus afterwards: the entrance is started by the event, not by a mount)
  const [entering, setEntering] = useState(false);
  useEffect(() => { if (!enter) return; setEntering(true); const t = setTimeout(() => setEntering(false), 640); return () => clearTimeout(t); }, [enter]);
  const step = stepOf(state.mode, actionsOf(node));
  useEffect(() => { if (step !== state.mode) dispatch({ t: 'cancel' }); }, [step, state.mode]);
  // after a step opens or closes, and after a decision changed where the node stands, the focus goes to the field the step
  // asks for, else to the card: the button that was pressed is gone, and the focus would fall to the page
  const card = useRef<HTMLElement>(null);
  const standing = standingOf(node).kind;
  const was = useRef({ step, standing });
  useEffect(() => {
    const same = was.current.step === step && was.current.standing === standing;
    was.current = { step, standing };
    if (!same) (card.current?.querySelector<HTMLElement>('.dc-field .inp') ?? card.current)?.focus();
  }, [step, standing]);
  return <DecisionView node={node} {...rest} state={state} dispatch={dispatch} entering={entering} cardRef={card} />;
}
