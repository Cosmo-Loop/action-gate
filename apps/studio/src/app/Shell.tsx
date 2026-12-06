import { useMemo, useRef, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { dismissNotice, noticeStore, serverStatus, UNAUTHORIZED_MESSAGE } from '../lib/errors';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { domainQ, toggleDomain, useDomains } from '../lib/domains';
import { useRoute } from '../lib/route';
import { defaultScreen, screens } from './registry';
import { GRADE_COLOR, GRADE_LABEL, partitionColor } from '../components/ui';

/**
 * Shell (control room) — left rail + screen. Visited screens are not unmounted, only hidden with `hidden` (keep-alive).
 *  Each screen's local state (live log, selection, search) and SSE subscriptions survive menu navigation,
 *  and jobs run in the server's job manager, so they continue regardless of the screen.
 */
export function Shell() {
  const { screen: current } = useRoute();
  const screen = useMemo(() => screens.find((s) => s.id === (current || defaultScreen)) || screens[0], [current]);
  const visited = useRef(new Set<string>());
  visited.current.add(screen.id);

  const dom = useDomains();
  const health = useQuery({ queryKey: ['health'], queryFn: api.health, refetchInterval: 15000 });
  const sources = useQuery({ queryKey: ['sources'], queryFn: api.sources, refetchInterval: 5000 });
  const stats = useQuery({ queryKey: ['stats', dom.param], queryFn: () => api.stats(domainQ(dom.param)), refetchInterval: 15000 });
  const statsAll = useQuery({ queryKey: ['stats', ''], queryFn: () => api.stats(), refetchInterval: 30000 });
  const running = sources.data?.filter((s) => s.activeRun) ?? [];
  const groups = useMemo(() => [...new Set(screens.map((s) => s.group))], []);
  const total = stats.data?.total ?? 0;
  const notices = useSyncExternalStore(noticeStore.subscribe, noticeStore.notices, noticeStore.notices);
  const authFailed = useSyncExternalStore(noticeStore.subscribe, noticeStore.authFailed, noticeStore.authFailed);
  const server = serverStatus(health.data, health.error, authFailed);

  return (
    <div className="flex h-screen">
      <aside className="w-60 shrink-0 border-r border-line bg-bg1 flex flex-col">
        {/* Product name as text: the operator UI is part of ActionGate and carries no separate brand */}
        <div className="px-4 h-12 flex items-center border-b border-line">
          <span className="text-[15px] font-semibold tracking-tight text-ink select-none">ActionGate <span className="text-muted font-normal">Studio</span></span>
        </div>
        {/* Partition (domain) toggles — query scope for every screen; the union of enabled ones is shown. */}
        <div className="px-3 py-2.5 border-b border-line">
          {/* Two groups: product / project — metadata comes from the server's actiongate.sources.json `partitions` */}
          {(['product', 'project'] as const).map((kind) => {
            const ids = dom.all.filter((d) => (dom.meta[d]?.kind ?? 'project') === kind);
            if (ids.length === 0) return null;
            return (
              <div key={kind} className="mb-1.5 last:mb-0">
                <div className="px-1 pb-1 text-[10px] uppercase tracking-[.14em] text-dim">{kind === 'product' ? 'Product' : 'Projects'}</div>
                <div className="flex flex-wrap gap-1.5">
                  {ids.map((d) => {
                    const on = dom.isOn(d);
                    const n = statsAll.data?.byDomain?.[d] ?? 0;
                    const m = dom.meta[d];
                    return (
                      <button key={d} onClick={() => toggleDomain(d)} title={`${m?.label ?? d} · ${n} nodes${m?.note ? `\n${m.note}` : ''}`}
                        className={`inline-flex items-center gap-1.5 h-6 px-2 rounded-md border text-[11px] mono transition-colors ${on ? 'border-amber/60 bg-amber/10 text-ink' : 'border-line text-dim hover:text-muted'}`}>
                        <span className="h-1.5 w-1.5 rounded-full" style={{ background: on ? partitionColor(d) : 'var(--color-bg3)' }} />
                        {d}
                        <span className={on ? 'text-muted' : 'text-dim'}>{n}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
          {dom.all.length === 0 && <span className={`text-[11px] ${server.tone === 'ok' ? 'text-dim' : 'text-red'}`}>{server.tone === 'ok' ? 'Waiting for server…' : server.text}</span>}
        </div>
        <nav className="flex-1 overflow-auto px-2 py-3">
          {groups.map((g) => (
            <div key={g} className="mb-4">
              <div className="px-2 pb-1 text-[10px] uppercase tracking-[.14em] text-dim">{g}</div>
              {screens.filter((s) => s.group === g).map((s) => {
                const on = s.id === screen.id;
                return (
                  <a key={s.id} href={`#/${s.id}`}
                    className={`flex items-center gap-2 rounded-md px-2 h-8 text-[13px] ${on ? 'bg-bg3 text-ink' : 'text-muted hover:bg-bg2 hover:text-ink'}`}>
                    <span className={`w-1 h-4 rounded-sm ${on ? 'bg-amber' : 'bg-transparent'}`} />
                    <span className="w-4 text-center opacity-80 mono">{s.icon}</span>{s.title}
                    {s.id === 'pipeline' && running.length > 0 && (
                      <span className="ml-auto inline-flex items-center gap-1.5 text-[10px] text-amber mono"><span className="live-dot" />{running.length}</span>
                    )}
                  </a>
                );
              })}
            </div>
          ))}
        </nav>

        {/* KB summary — grade distribution bar */}
        <div className="px-4 py-3 border-t border-line">
          <div className="flex items-baseline justify-between text-[11px] text-muted"><span>KB</span><span className="mono text-ink">{total} <span className="text-dim">nodes</span> · {stats.data?.links ?? 0} <span className="text-dim">links</span></span></div>
          <div className="mt-2 h-1.5 w-full flex overflow-hidden rounded-sm bg-bg3">
            {(['VERIFIED', 'DICTIONARY', 'INFERRED', 'DRAFT'] as const).map((g) => {
              const n = stats.data?.byGrade?.[g] ?? 0;
              return n > 0 ? <span key={g} style={{ width: `${(n / Math.max(total, 1)) * 100}%`, background: GRADE_COLOR[g] }} title={`${g} ${n}`} /> : null;
            })}
          </div>
          <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-muted mono">
            {(['VERIFIED', 'DICTIONARY', 'INFERRED', 'DRAFT'] as const).map((g) => (
              <span key={g} className="inline-flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full" style={{ background: GRADE_COLOR[g] }} />{GRADE_LABEL[g]} {stats.data?.byGrade?.[g] ?? 0}</span>
            ))}
            {(stats.data?.stale ?? 0) > 0 && <span className="inline-flex items-center gap-1 text-stale"><span className="h-1.5 w-1.5 rounded-full bg-stale" />stale {stats.data?.stale}</span>}
          </div>
        </div>

        {running.length > 0 && (
          <div className="px-4 py-2 text-[11px] text-amber border-t border-line flex items-center gap-2"><span className="live-dot" />running · {running.map((s) => s.id).join(', ')}</div>
        )}
        <div className="px-4 h-9 flex items-center gap-2 text-[11px] text-muted border-t border-line mono">
          <span className={`h-1.5 w-1.5 rounded-full ${server.tone === 'ok' ? 'bg-green' : 'bg-red'}`} />
          <span className={`truncate ${server.tone === 'ok' ? '' : 'text-red'}`} title={server.text}>{server.text}</span>
        </div>
      </aside>

      <main className="flex-1 min-w-0 min-h-0 flex flex-col">
        {/* Failures stay visible until dismissed: an authentication problem first, then each failed action */}
        {(authFailed || notices.length > 0) && (
          <div className="shrink-0 px-4 pt-3 space-y-1.5" aria-live="polite">
            {authFailed && <div role="alert" className="rounded-md border border-red/60 bg-red/10 px-3 py-1.5 text-[12px] text-red">{UNAUTHORIZED_MESSAGE}</div>}
            {notices.map((n) => (
              <div key={n.id} role="alert" className="flex items-start gap-2 rounded-md border border-red/60 bg-bg1 px-3 py-1.5 text-[12px]">
                <span className="text-red font-medium shrink-0">{n.label} failed</span>
                <span className="text-ink min-w-0 break-words">{n.message}</span>
                <button type="button" onClick={() => dismissNotice(n.id)} className="ml-auto shrink-0 text-dim hover:text-ink" title="Dismiss">✕</button>
              </div>
            ))}
          </div>
        )}
        {screens.filter((s) => visited.current.has(s.id)).map((s) => {
          const Comp = s.component;
          return <div key={s.id} hidden={s.id !== screen.id} className="flex-1 min-h-0 flex flex-col p-4 gap-3 overflow-hidden"><ErrorBoundary name={s.title}><Comp /></ErrorBoundary></div>;
        })}
      </main>
    </div>
  );
}
