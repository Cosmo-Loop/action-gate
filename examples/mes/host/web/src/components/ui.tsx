import type { ReactNode } from 'react';
export const Card = ({ title, children, right }: { title?: ReactNode; children: ReactNode; right?: ReactNode }) => (
  <section className="bg-card border border-line rounded-lg overflow-hidden">
    {title !== undefined && <header className="px-3 h-10 flex items-center justify-between border-b border-line"><h2 className="lbl">{title}</h2>{right}</header>}
    <div className="p-3">{children}</div>
  </section>
);
/** A tag. `ok`: a state that is in order · `dim`: a state that is not there yet · `person`: a person is waited for, or decided ·
 *  `deny`: a refusal or a failure · `gate`: the gate speaking (the one solid block) · `gate-deny`: the gate refusing. */
const TONE: Record<string, string> = {
  ok: 'border-ctl text-ink', dim: 'border-line text-dim', ink: 'border-ink text-ink',
  person: 'border-person-line bg-person-wash text-person-text', deny: 'border-refuse-line text-refuse-text',
  gate: 'border-gate bg-gate text-on-gate', 'gate-deny': 'border-gate bg-gate text-gate-refuse',
};
export const Badge = ({ tone = 'dim', children, title }: { tone?: keyof typeof TONE; children: ReactNode; title?: string }) => <span title={title} className={`inline-block rounded border px-1.5 text-[10.5px] font-medium leading-[17px] uppercase tracking-[0.05em] whitespace-nowrap align-middle ${TONE[tone]}`}>{children}</span>;
/** The tone of a state. What went through is `ok`; what a person is waited for, or decided, is `person`; what was refused or
 *  failed is `deny`; anything else — a state of the business that is simply not there yet, or over — is neutral. */
export const statusTone = (s: string): keyof typeof TONE => (['RELEASED', 'IN_PROGRESS', 'OK', 'RUN', 'PASS', 'executed', 'allow'].includes(s) ? 'ok' : ['proposed', 'confirmed'].includes(s) ? 'person' : ['CANCELLED', 'DOWN', 'FAIL', 'SCRAPPED', 'rejected', 'failed', 'interrupted', 'deny'].includes(s) ? 'deny' : 'dim');
/** A button. `block`: the main action, a block of ink · `ghost`: an outline · `decide`: the orange fill, for one thing only — a person
 *  deciding (confirming a command) · `deny`: a destructive action, a red label and outline, never a red fill. */
export const Btn = ({ children, onClick, disabled, tone = 'block', small }: { children: ReactNode; onClick?: () => void; disabled?: boolean; tone?: 'block' | 'ghost' | 'decide' | 'deny'; small?: boolean }) => (
  <button onClick={onClick} disabled={disabled} className={`rounded-md border font-semibold uppercase tracking-[0.05em] ${small ? 'px-2.5 py-1 text-[11px]' : 'px-3 py-1.5 text-[12px]'} disabled:opacity-40 ${
    tone === 'block' ? 'border-block bg-block text-on-block hover:bg-block-hover' : tone === 'decide' ? 'border-person-line bg-person text-on-person hover:bg-person-hover'
    : tone === 'deny' ? 'border-refuse-line bg-card text-refuse-text hover:bg-refuse-wash' : 'border-ctl bg-card text-ink hover:bg-raised'}`}>{children}</button>
);
export const Field = ({ label, children }: { label: string; children: ReactNode }) => <label className="flex flex-col gap-1 text-[12px] text-muted">{label}<span className="text-ink">{children}</span></label>;
export const inputCls = 'w-full rounded-md border border-ctl bg-card px-2 py-1 text-[13px] text-ink outline-none focus:border-ink';
