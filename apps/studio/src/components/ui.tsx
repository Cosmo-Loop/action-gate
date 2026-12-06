/** Shared primitives — control-room look. No external UI library. */
import type { ReactNode } from 'react';

export const GRADE_COLOR: Record<string, string> = { DICTIONARY: 'var(--color-teal)', VERIFIED: 'var(--color-green)', INFERRED: 'var(--color-orange)', DRAFT: 'var(--color-pink)' };
// Partition names are whatever a deployment declares, so colours come from the name, not from a fixed list: the same
// partition keeps its colour across reloads and screens. Hex values because the graph canvas mixes alpha into them.
export const PARTITION_PALETTE = ['#8f7bff', '#5ea8ff', '#4cc9c0', '#e8a35a', '#d77fd0', '#9ccf5a', '#f07f8a', '#c9b458'] as const;
export const partitionColor = (d: string): string => {
  let h = 2166136261; // FNV-1a
  for (let i = 0; i < d.length; i++) { h ^= d.charCodeAt(i); h = Math.imul(h, 16777619); }
  return PARTITION_PALETTE[(h >>> 0) % PARTITION_PALETTE.length];
};
export const GRADE_LABEL: Record<string, string> = { DICTIONARY: 'Dictionary', VERIFIED: 'Verified', INFERRED: 'Inferred', DRAFT: 'Draft' };

export function Panel({ title, right, children, className = '', pad = true }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string; pad?: boolean }) {
  return (
    <section className={`rounded-lg border border-line bg-bg1 flex flex-col min-h-0 ${className}`}>
      {(title || right) && (
        <header className="flex items-center gap-2 px-3 h-9 border-b border-line text-[12px] tracking-wide text-muted uppercase shrink-0">
          <span className="font-medium text-ink normal-case tracking-normal">{title}</span>
          <span className="ml-auto flex items-center gap-2 normal-case tracking-normal">{right}</span>
        </header>
      )}
      <div className={`min-h-0 flex-1 ${pad ? 'p-3' : ''}`}>{children}</div>
    </section>
  );
}

export function Stat({ label, value, tone, live }: { label: string; value: ReactNode; tone?: string; live?: boolean }) {
  return (
    <div className="rounded-md border border-line bg-bg2 px-3 py-2 min-w-0">
      <div className="flex items-center gap-1.5 text-[11px] text-muted">{live && <span className="live-dot" />}{label}</div>
      <div className="mono text-xl leading-tight tabular-nums mt-0.5" style={tone ? { color: tone } : undefined}>{value}</div>
    </div>
  );
}

export function Grade({ g, small }: { g: string; small?: boolean }) {
  const c = GRADE_COLOR[g] || 'var(--color-muted)';
  return (
    <span className={`inline-flex items-center gap-1 rounded-sm border px-1.5 ${small ? 'text-[10px] h-4' : 'text-[11px] h-5'} mono`} style={{ borderColor: c, color: c }}>
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: c }} />{small ? g[0] : g}
    </span>
  );
}

export function Btn({ children, onClick, disabled, tone = 'default', size = 'md', title }: { children: ReactNode; onClick?: () => void; disabled?: boolean; tone?: 'default' | 'primary' | 'ghost' | 'danger' | 'verify'; size?: 'sm' | 'md'; title?: string }) {
  const base = 'inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
  const sz = size === 'sm' ? 'h-6 px-2 text-[11px]' : 'h-7 px-3 text-[12px]';
  const t = {
    default: 'border-line bg-bg2 hover:bg-bg3 text-ink',
    primary: 'border-amber/60 bg-amber/15 hover:bg-amber/25 text-amber',
    verify: 'border-green/60 bg-green/15 hover:bg-green/25 text-green',
    ghost: 'border-transparent hover:bg-bg3 text-muted hover:text-ink',
    danger: 'border-red/60 bg-red/10 hover:bg-red/20 text-red',
  }[tone];
  return <button title={title} onClick={onClick} disabled={disabled} className={`${base} ${sz} ${t}`}>{children}</button>;
}

export function Input({ value, onChange, placeholder, className = '', onKeyDown }: { value: string; onChange: (v: string) => void; placeholder?: string; className?: string; onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void }) {
  return <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} onKeyDown={onKeyDown}
    className={`h-7 rounded-md border border-line bg-bg0 px-2 text-[12px] text-ink placeholder:text-dim outline-none focus:border-amber/60 ${className}`} />;
}

export function Select({ value, onChange, options, className = '' }: { value: string; onChange: (v: string) => void; options: { value: string; label: string }[]; className?: string }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={`h-7 rounded-md border border-line bg-bg0 px-2 text-[12px] text-ink outline-none focus:border-amber/60 ${className}`}>
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="h-full flex items-center justify-center text-dim text-[12px]">{children}</div>;
}

// ISO (UTC) → browser local time. Server timestamps arrive in UTC, so slicing them as-is would be off by the local offset
const pad = (n: number) => String(n).padStart(2, '0');
const toLocal = (iso?: string) => { if (!iso) return null; const d = new Date(iso); return isNaN(d.getTime()) ? null : d; };
export const fmtTime = (iso?: string) => { const d = toLocal(iso); return d ? `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` : ''; };
export const fmtDT = (iso?: string) => { const d = toLocal(iso); return d ? `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}` : ''; };

/* ── Inline icons (no external library, currentColor). The path data of IcPlay, IcRotate, IcEye and IcStop is copied from
   Lucide (https://lucide.dev), which requires this notice to travel with it:

   ISC License
   Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT). All other copyright (c)
   for Lucide are held by Lucide Contributors 2022.
   Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted,
   provided that the above copyright notice and this permission notice appear in all copies.
   THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL
   IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
   INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
   ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
   THIS SOFTWARE. ── */
function Svg({ children, size = 13 }: { children: ReactNode; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden className="shrink-0">
      {children}
    </svg>
  );
}
export const IcPlay = ({ size }: { size?: number }) => <Svg size={size}><polygon points="6 3 20 12 6 21 6 3" /></Svg>;
export const IcRotate = ({ size }: { size?: number }) => <Svg size={size}><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" /><path d="M21 3v5h-5" /></Svg>;
export const IcEye = ({ size }: { size?: number }) => <Svg size={size}><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" /><circle cx="12" cy="12" r="3" /></Svg>;
export const IcStop = ({ size }: { size?: number }) => <Svg size={size}><rect x="6" y="6" width="12" height="12" rx="1" /></Svg>;
