/**
 * The answer block of an agent turn. A claim the gate let through but could not check (`requiresConfirm`) is shown
 * as such, on that claim, with the gate's own reason (`note`): the host contract requires it to be rendered
 * distinctly, and the operator must be able to tell a checked sentence from one that only a person can check.
 */
export interface Claim { text: string; evidence: string; requiresConfirm?: boolean; note?: string }

const FALLBACK_NOTE = 'the gate could not check this claim against its evidence — needs a human check';

export function AnswerClaims({ answer, answerRequiresConfirm, dropped, error, refsOf, onOpenStep }: {
  answer: Claim[] | null; answerRequiresConfirm: boolean; dropped: { text: string; reason: string }[]; error?: string;
  refsOf: (evidence: string) => number[]; onOpenStep: (n: number) => void;
}) {
  const claims = answer ?? [];
  const unchecked = claims.filter((a) => a.requiresConfirm).length;
  const flag = unchecked ? ` · ${unchecked} of ${claims.length} need a human check` : answerRequiresConfirm ? ' · needs a human check' : '';
  return (
    <div className="text-[11px] border-t border-line pt-2">
      <div className="text-dim mb-1">Answer — claims the citation/observation gate let through<span className={flag ? 'text-amber' : ''}>{flag}</span></div>
      {claims.length ? claims.map((a, i) => {
        const refs = refsOf(a.evidence);
        return (
          <div key={i} data-claim={a.requiresConfirm ? 'needs-human-check' : 'checked'} className={`mb-1 ${a.requiresConfirm ? 'border-l-2 border-amber pl-2' : ''}`}>
            <div className="flex items-start gap-1.5">
              <span className={a.requiresConfirm ? 'text-ink/80' : 'text-ink'}>{a.text}</span>
              <span className="shrink-0 inline-flex items-center gap-1">
                {a.requiresConfirm && <span className="mono text-[10px] px-1 rounded-sm border border-amber/60 text-amber">needs a human check</span>}
                <span className="mono text-[10px] px-1 rounded-sm border border-line text-dim cursor-help" title={a.evidence}>evidence</span>
                {refs.map((n) => <button key={n} onClick={() => onOpenStep(n)} className="mono text-[10px] text-amber hover:underline" title={`Open observation #${n}`}>#{n}</button>)}
              </span>
            </div>
            {a.requiresConfirm && <div className="text-[10.5px] text-amber/90">{a.note || FALLBACK_NOTE}</div>}
          </div>
        );
      }) : <div className="text-dim">No grounded claims{dropped.length ? ` (dropped ${dropped.length}: ${[...new Set(dropped.map((d) => d.reason.split(':')[0]))].join(', ')})` : ''}{error ? ` · ${error}` : ''}</div>}
      {dropped.length ? <details className="mt-1 text-dim"><summary className="cursor-pointer">Dropped claims {dropped.length} — sentences the gate rejected (no evidence or observation mismatch)</summary>{dropped.map((d, i) => <div key={i} className="ml-2">· {d.text} <span className="mono">[{d.reason}]</span></div>)}</details> : null}
    </div>
  );
}
