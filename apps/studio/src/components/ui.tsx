/** Time formatting, and the four icons copied from Lucide. Everything else that is shared lives in its own file here and is
 *  exported from ./index.ts. */
import type { ReactNode } from 'react';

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
