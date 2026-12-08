/**
 * A claim of an answer, after the gate judged it by what it cites. The judgement is lexical, by fixed rules (the
 * repository README, "How a turn works"): it is not a proof that the sentence is true.
 *   checked            accepted: the gate's rules found nothing against it. Shown quietly
 *   needs-human-check  kept · unchecked (`requiresConfirm`): shown, not established. An orange frame and the gate's own
 *                      reason. The host contract asks for it to be told apart on the claim itself
 *   dropped            the gate removed it: struck through, with its reason code. It is not part of the answer
 * ClaimBody is the sentence with its note. ClaimRow is the same claim as a row of a turn's lanes: what it cites on the
 * model's side, the verdict on the gate, the sentence on the answer's side.
 */
import type { ReactNode } from 'react';
import { Ref } from './Tag';
import { VerdictBadge } from './Verdict';
import { CLAIM_CODES } from '../lib/codes';
import { middleEllipsis } from '../lib/text';

export type ClaimKind = 'checked' | 'needs-human-check' | 'dropped';
export const FALLBACK_NOTE = 'the gate could not check this claim against its evidence — needs a human check';

export function ClaimBody({ kind, text, note, code, detail }: { kind: ClaimKind; text: string; /** the gate's reason, for an unchecked claim */ note?: string; /** the reason code of a dropped claim */ code?: string; detail?: string }) {
  return (
    <div className="cl" data-claim={kind}>
      <p className="cl-t">{text}</p>
      {kind === 'needs-human-check' && <p className="cl-n"><span className="lead">Needs a human check.</span> {note || FALLBACK_NOTE}</p>}
      {kind === 'dropped' && <p className="cl-n"><span className="code">{code || 'NO CODE GIVEN'}{detail ? `:${detail}` : ''}</span>{code && CLAIM_CODES[code] ? ` · ${CLAIM_CODES[code]}` : ''} · not shown as an answer</p>}
    </div>
  );
}

/** What a claim cites, as it is known: the normalised citations (`obs:N`, node ids) when the gate reported them, else the
 *  evidence text. `open` is given the citation; return a handler to make it a button. */
export function Cites({ cites, evidence, open }: { cites?: string[]; evidence?: string; open?: (cite: string) => (() => void) | undefined }) {
  const list = (cites ?? []).filter(Boolean);
  if (!list.length) return <span className="cite" title={evidence || undefined}>{evidence ? 'cites' : 'cites nothing'}{evidence ? <> <span className="mono">{evidence.length > 28 ? `${evidence.slice(0, 26)}…` : evidence}</span></> : null}</span>;
  const shown = list.slice(0, 2);
  return (
    <>
      <span className="cite">cites</span>
      <span className="cites" title={evidence || list.join(', ')}>
        {shown.map((c) => <Ref key={c} onClick={open?.(c)} title={c}>{c.startsWith('obs:') ? c : middleEllipsis(c.split('/').slice(-1)[0], 28)}</Ref>)}
        {list.length > shown.length && <span className="cite mono">+{list.length - shown.length}</span>}
      </span>
    </>
  );
}

export function ClaimRow({ kind, text, note, code, detail, cites, evidence, open, enter, lead }: {
  kind: ClaimKind; text: string; note?: string; code?: string; detail?: string; cites?: string[]; evidence?: string;
  open?: (cite: string) => (() => void) | undefined; enter?: boolean; lead?: ReactNode;
}) {
  return (
    <div className={enter ? 'row claim enter' : 'row claim'} data-c={kind}>
      <div className="c c-model" data-lane="The model claimed"><div className="l1">{lead}<Cites cites={cites} evidence={evidence} open={open} /><span className="wire" /></div></div>
      <div className="c c-gate" data-lane="The gate judged">
        <span className="gw" />{kind === 'needs-human-check' && <span className="gw fwd" />}
        <VerdictBadge verdict={kind === 'checked' ? 'accepted' : kind === 'dropped' ? 'dropped' : 'kept'} code={code} />
      </div>
      <div className="c c-ans" data-lane={kind === 'dropped' ? 'Not shown as an answer' : 'The answer'}>
        {kind === 'dropped' ? <span /> : <span className="wire in" />}
        <ClaimBody kind={kind} text={text} note={note} code={code} detail={detail} />
      </div>
    </div>
  );
}
