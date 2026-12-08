/**
 * The Graph screen's legend: what the hues, the forms and the orange mean, with the counts of what is drawn.
 *  · Partition  the square of its hue, its id, its nodes. A click fits that partition into view. Then how many nodes and
 *               links the picture holds in all.
 *  · Grade      the four forms. A click hides or shows that grade (a filter, like the search).
 *  · Waits for a person   the two kinds, each with its count: pending review (a draft or an observed node nobody has
 *               reviewed, its form in orange) and verify again (a node a person had verified whose source changed, an orange
 *               ring around its mark). A click goes to the next one of that kind.
 * Each of the three is a line of its own, and the legend is as wide as its longest line: no line stands alone in a wide bar.
 */
import { memo } from 'react';
import { G_OTHER, GRADE_ORDER, type GraphModel } from '../../lib/graph';
import { WAIT_LABEL, type WaitKind } from '../../lib/review';
import { GRADE_HOW, GRADE_LABEL, GradeGlyph } from '../Grade';

/** The mark of a node that waits for a person, as the canvas draws it: a draft's dashed ring in orange (pending review),
 *  or a mark with an orange ring around it (verify again). */
export function WaitGlyph({ kind = 'reverify', size = 14 }: { kind?: WaitKind; size?: number }) {
  return (
    <svg className="gg" width={size} height={size} viewBox="0 0 14 14" aria-hidden="true">
      {kind === 'pending'
        ? <circle cx="7" cy="7" r="4.9" fill="none" stroke="var(--person-line)" strokeWidth="1.5" strokeDasharray="2.3 1.8" />
        : <><circle cx="7" cy="7" r="5.5" fill="none" stroke="var(--person-line)" strokeWidth="2" /><circle cx="7" cy="7" r="2.4" fill="var(--g-dictionary)" /></>}
    </svg>
  );
}
const WAIT_HOW: Record<WaitKind, string> = {
  pending: 'Drafts and observed nodes nobody has reviewed: their forms are drawn in orange. Click to go to the next one',
  reverify: 'Nodes a person had verified whose source changed since: an orange ring around the mark. Click to go to the next one',
};

export const GraphLegend = memo(function GraphLegend({ g, hue, gradesOff, onGrade, onPartition, onNextWait }: {
  g: GraphModel; hue: (id: string) => string; gradesOff: ReadonlySet<string>; onGrade: (grade: string) => void; onPartition: (index: number) => void; onNextWait: (kind: WaitKind) => void;
}) {
  const n = (v: number) => v.toLocaleString('en-US');
  const waits: [WaitKind, number][] = [['pending', g.pending], ['reverify', g.again]];
  return (
    <>
      <span className="grp">
        <span className="lbl">Partition</span>
        {g.parts.map((p, i) => (
          <button key={p} type="button" className="it" onClick={() => onPartition(i)} title={`Fit ${p} into view`}>
            <span className="sw" style={{ background: hue(p) }} />{p} <b>{n(g.partCount[i])}</b>
          </button>
        ))}
        <span className="it g-all"><b>{n(g.n)}</b> {g.n === 1 ? 'node' : 'nodes'} · <b>{n(g.m)}</b> {g.m === 1 ? 'link' : 'links'}</span>
      </span>
      <span className="grp">
        <span className="lbl">Grade</span>
        {GRADE_ORDER.map((name, code) => (
          <button key={name} type="button" className={g.gradeCount[code] ? 'it' : 'it is-zero'} aria-pressed={!gradesOff.has(name)} onClick={() => onGrade(name)} title={`${GRADE_HOW[name]} · click to hide or show`}>
            <span aria-hidden="true"><GradeGlyph grade={name} /></span>{GRADE_LABEL[name]} <b>{n(g.gradeCount[code])}</b>
          </button>
        ))}
        {g.gradeCount[G_OTHER] > 0 && <span className="it" title="Nodes whose grade is none of the four"><span aria-hidden="true"><GradeGlyph grade="" /></span>other <b>{n(g.gradeCount[G_OTHER])}</b></span>}
      </span>
      {(g.waits > 0 || g.stale > 0) && (
        <span className="grp" data-waits={g.waits}>
          {g.waits > 0 && <span className="lbl">Waits for a person</span>}
          {g.waits > 0 && waits.map(([kind, count]) => (count > 0
            ? <button key={kind} type="button" className="it w" data-wait={kind} data-n={count} onClick={() => onNextWait(kind)} title={WAIT_HOW[kind]}><WaitGlyph kind={kind} />{WAIT_LABEL[kind]} <b>{n(count)}</b></button>
            : <span key={kind} className="it is-zero" data-wait={kind} data-n={0}>{WAIT_LABEL[kind]} <b>0</b></span>))}
          {g.stale > 0 && <span className="it" title="Nodes whose source is gone: drawn faint. They wait for nobody"><span className="g-stale" aria-hidden="true" />stale <b>{n(g.stale)}</b></span>}
        </span>
      )}
    </>
  );
});
