import type { ReactNode } from 'react';
export const Card = ({ title, children, right }: { title?: ReactNode; children: ReactNode; right?: ReactNode }) => (
  <section className="bg-card border border-line rounded-lg overflow-hidden">
    {title !== undefined && <header className="px-3 h-9 flex items-center justify-between border-b border-line"><h2 className="text-[12px] font-semibold tracking-wide text-muted uppercase">{title}</h2>{right}</header>}
    <div className="p-3">{children}</div>
  </section>
);
const TONE: Record<string, string> = { ok: 'bg-ok-soft text-ok', warn: 'bg-warn-soft text-warn', deny: 'bg-deny-soft text-deny', gate: 'bg-gate-soft text-gate', brand: 'bg-brand-soft text-brand', dim: 'bg-paper text-muted' };
export const Badge = ({ tone = 'dim', children, title }: { tone?: keyof typeof TONE; children: ReactNode; title?: string }) => <span title={title} className={`inline-block rounded px-1.5 py-0.5 text-[11px] font-medium leading-4 ${TONE[tone]}`}>{children}</span>;
export const statusTone = (s: string): keyof typeof TONE => (['RELEASED', 'IN_PROGRESS', 'OK', 'RUN', 'PASS', 'executed', 'allow'].includes(s) ? 'ok' : ['HOLD', 'PLANNED', 'IDLE', 'proposed', 'confirmed'].includes(s) ? 'warn' : ['CANCELLED', 'DOWN', 'FAIL', 'SCRAPPED', 'rejected', 'failed', 'interrupted', 'deny'].includes(s) ? 'deny' : 'dim');
export const Btn = ({ children, onClick, disabled, tone = 'brand', small }: { children: ReactNode; onClick?: () => void; disabled?: boolean; tone?: 'brand' | 'ghost' | 'deny'; small?: boolean }) => (
  <button onClick={onClick} disabled={disabled} className={`rounded-md font-medium ${small ? 'px-2 py-1 text-[12px]' : 'px-3 py-1.5 text-[13px]'} disabled:opacity-40 ${tone === 'brand' ? 'bg-brand text-white hover:bg-[#2451c0]' : tone === 'deny' ? 'bg-deny text-white' : 'border border-line bg-card hover:bg-paper'}`}>{children}</button>
);
export const Field = ({ label, children }: { label: string; children: ReactNode }) => <label className="flex flex-col gap-1 text-[12px] text-muted">{label}<span className="text-ink">{children}</span></label>;
export const inputCls = 'w-full rounded-md border border-line bg-card px-2 py-1 text-[13px] text-ink outline-none focus:border-brand';
