/**
 * Knowledge grades. A grade is an order of trust and is drawn as ink weight and form, never as a hue:
 *   VERIFIED    a solid disc with a ring   a person promoted it
 *   DICTIONARY  a solid dot                a deterministic parser wrote it
 *   INFERRED    an open ring with a pip    observed
 *   DRAFT       a dashed ring              written by a model
 * GradeGlyph is the mark alone (always with an accessible name); GradeBadge is the mark and the word.
 */
export const GRADES = ['VERIFIED', 'DICTIONARY', 'INFERRED', 'DRAFT'] as const;
export type GradeName = (typeof GRADES)[number];
export const GRADE_LABEL: Record<string, string> = { VERIFIED: 'Verified', DICTIONARY: 'Dictionary', INFERRED: 'Inferred', DRAFT: 'Draft' };
export const GRADE_HOW: Record<string, string> = { VERIFIED: 'a person promoted it', DICTIONARY: 'deterministic parser', INFERRED: 'observed', DRAFT: 'written by a model' };
const known = (g: string): g is GradeName => (GRADES as readonly string[]).includes(g);

export function GradeGlyph({ grade, size = 12, title }: { grade: string; size?: number; /** defaults to the grade and how it came about */ title?: string }) {
  const c = known(grade) ? `var(--g-${grade.toLowerCase()})` : 'var(--text-3)';
  const name = title ?? (known(grade) ? `${grade} · ${GRADE_HOW[grade]}` : grade);
  return (
    <svg className="gg" width={size} height={size} viewBox="0 0 12 12" role="img" aria-label={name}>
      <title>{name}</title>
      {grade === 'VERIFIED' ? <><circle cx="6" cy="6" r="5.2" fill="none" stroke={c} strokeWidth="1" /><circle cx="6" cy="6" r="3.3" fill={c} /></>
        : grade === 'DICTIONARY' ? <circle cx="6" cy="6" r="3.3" fill={c} />
        : grade === 'INFERRED' ? <><circle cx="6" cy="6" r="4.2" fill="none" stroke={c} strokeWidth="1.6" /><circle cx="6" cy="6" r="1.5" fill={c} /></>
        : grade === 'DRAFT' ? <circle cx="6" cy="6" r="4.2" fill="none" stroke={c} strokeWidth="1.4" strokeDasharray="2 1.6" />
        : <path d="M3 6h6" stroke={c} strokeWidth="1.4" />}
    </svg>
  );
}

export function GradeBadge({ grade }: { grade: string }) {
  return <span className={`grade ${known(grade) ? grade : ''}`.trim()}><GradeGlyph grade={grade} title={known(grade) ? GRADE_HOW[grade] : grade} />{grade}</span>;
}
