/**
 * The claims of one step of an agent turn, as rows of the turn's lanes: a header, then every claim crossing the gate.
 * The gate judges a claim by what it cites, by fixed lexical rules, and the claim is then one of three things:
 *   accepted          shown quietly
 *   kept · unchecked  (`requiresConfirm`) shown, not established: framed on that claim with the gate's own reason (`note`).
 *                     The host contract requires it to be told apart, and the operator must be able to tell a sentence
 *                     the gate accepted from one only a person can check
 *   dropped           struck through, with its reason code; not part of the answer
 * (The gate reports the claims it let through and the ones it dropped as two lists: the first list comes first here, each
 * list in the model's order.)
 * A step that proposed neither an action nor a claim has nothing to judge, and its header says so.
 */
import { ClaimRow } from './Claim';
import { VerdictBadge } from './Verdict';
import { useEntrance } from './useEntrance';
import { plural } from '../lib/text';

export interface Claim { text: string; evidence: string; cites?: string[]; requiresConfirm?: boolean; note?: string }
export interface Dropped { text: string; reason: string; code?: string; detail?: string; cites?: string[] }

/** `reason` is `CODE` or `CODE:detail`; the core also hands both parts out separately, older results only the reason. */
const codeOf = (d: Dropped): { code: string; detail?: string } => {
  if (d.code) return { code: d.code, detail: d.detail };
  const at = d.reason.indexOf(':');
  return at === -1 ? { code: d.reason } : { code: d.reason.slice(0, at), detail: d.reason.slice(at + 1) };
};

export function AnswerClaims({ answer, answerRequiresConfirm, dropped, error, refsOf, onOpenStep, step, final = true, enter, collapsed, onToggle }: {
  answer: Claim[] | null; answerRequiresConfirm: boolean; dropped: Dropped[]; error?: string;
  /** Steps named in an evidence text ("observation #2"), for a claim that carries no normalised citations */
  refsOf: (evidence: string) => number[]; onOpenStep: (n: number) => void;
  /** The step these claims belong to, for the header */
  step?: number;
  /** False for what the model said while it proposed an action: it is not the turn's answer */
  final?: boolean;
  /** The claims arrive with a streamed step: their rows rise into place, once */
  enter?: boolean;
  /** Only the header row is drawn (what a step said on its way, once the turn moved on); `onToggle` opens the claims */
  collapsed?: boolean; onToggle?: () => void;
}) {
  const claims = answer ?? [];
  const entering = useEntrance(!!enter);
  const unchecked = claims.filter((a) => a.requiresConfirm).length;
  const accepted = claims.length - unchecked;
  const total = claims.length + dropped.length;
  const flag = unchecked ? `${unchecked} of ${claims.length} need a human check` : answerRequiresConfirm ? 'needs a human check' : '';
  const open = (cite: string) => { const m = /^obs:(\d+)$/.exec(cite); return m ? () => onOpenStep(Number(m[1])) : undefined; };
  const citesOf = (c: { cites?: string[]; evidence?: string }) => (c.cites?.length ? c.cites : refsOf(c.evidence ?? '').map((n) => `obs:${n}`));
  const idx = step !== undefined ? <span className="idx mono">#{step}</span> : null;
  if (total === 0) {
    // nothing was proposed: there is no claim for the gate to judge, and this is not an answer
    return (
      <div className={entering ? 'row sub enter' : 'row sub'} data-v="none">
        <div className="c c-model">{idx}<span className="lbl">No action, no claim</span></div>
        <div className="c c-gate"><VerdictBadge verdict="none" /></div>
        <div className="c c-ans"><span className="lbl">No answer{error ? ` · ${error}` : ''}</span></div>
      </div>
    );
  }
  return (
    <>
      <div className={entering ? 'row sub enter' : 'row sub'}>
        <div className="c c-model">{idx}<span className="lbl">{final ? 'Final answer' : 'Said along the way'} · {plural(total, 'claim')}</span></div>
        <div className="c c-gate"><span className="lbl">judged by what it cites</span></div>
        <div className="c c-ans">
          <span className="lbl">
            {final ? 'The answer' : 'Not the final answer'} · {accepted} accepted · {dropped.length} dropped{flag ? <> · <span className="p">{flag}</span></> : null}
          </span>
          {onToggle ? <button type="button" className="link" aria-expanded={!collapsed} onClick={onToggle}>{collapsed ? 'show' : 'hide'}</button> : null}
        </div>
      </div>
      {!collapsed && claims.map((a, i) => (
        <ClaimRow key={`k${i}`} kind={a.requiresConfirm ? 'needs-human-check' : 'checked'} text={a.text} note={a.note} cites={citesOf(a)} evidence={a.evidence} open={open} enter={entering} />
      ))}
      {!collapsed && dropped.map((d, i) => { const c = codeOf(d); return <ClaimRow key={`d${i}`} kind="dropped" text={d.text} code={c.code} detail={c.detail} cites={d.cites} open={open} enter={entering} />; })}
    </>
  );
}
