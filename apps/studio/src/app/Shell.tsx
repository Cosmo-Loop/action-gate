import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { dismissNotice, noticeStore, serverStatus, UNAUTHORIZED_MESSAGE } from '../lib/errors';
import { domainQ, toggleDomain, useDomains } from '../lib/domains';
import { usePartitionHues } from '../lib/partitions';
import { useRoute } from '../lib/route';
import { WAIT_LABEL, waitWords } from '../lib/review';
import { useWaiting } from '../lib/useWaiting';
import { defaultScreen, screens } from './registry';
import { ErrorBoundary, GRADE_LABEL, GRADES, GradeGlyph, Icon, Need, Notice, PartitionChip, StatusDot, ThemeControl } from '../components';

/**
 * Shell — the rail and the stage. Visited screens are not unmounted, only hidden with `hidden` (keep-alive).
 *  Each screen's local state (live log, selection, search) and SSE subscriptions survive menu navigation,
 *  and jobs run in the server's job manager, so they continue regardless of the screen.
 *  The rail: brand, partition toggles (the query scope of every screen), the screens, the knowledge-base summary,
 *  the theme, the server. What waits for a person is counted once (lib/review.ts waitingOf): the summary names the two
 *  kinds, pending review and verify again, and the badge on Nodes is their sum.
 *  The first tab stop is a link past the rail, to the screen.
 */
export function Shell() {
  const { screen: current } = useRoute();
  const screen = useMemo(() => screens.find((s) => s.id === (current || defaultScreen)) || screens[0], [current]);
  const visited = useRef(new Set<string>());
  visited.current.add(screen.id);
  // on a narrow viewport the screens are a strip that scrolls sideways: the current one is brought into view
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const show = () => nav.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    show();
    addEventListener('resize', show);
    return () => removeEventListener('resize', show);
  }, [screen.id]);

  const dom = useDomains();
  const hues = usePartitionHues();
  const health = useQuery({ queryKey: ['health'], queryFn: api.health, refetchInterval: 15000 });
  const sources = useQuery({ queryKey: ['sources'], queryFn: api.sources, refetchInterval: 5000 });
  const stats = useQuery({ queryKey: ['stats', dom.param], queryFn: () => api.stats(domainQ(dom.param)), refetchInterval: 15000 });
  const statsAll = useQuery({ queryKey: ['stats', ''], queryFn: () => api.stats(), refetchInterval: 30000 });
  const running = sources.data?.filter((s) => s.activeRun) ?? [];
  const groups = useMemo(() => [...new Set(screens.map((s) => s.group))], []);
  const total = stats.data?.total ?? 0;
  const byGrade = stats.data?.byGrade ?? {};
  // what waits for a person, each node counted once: drafts and observed nodes nobody has reviewed (pending review), and
  // nodes whose source changed after a person verified them (verify again)
  const waiting = useWaiting(dom.param, stats.data);
  const { pending, reverify } = waiting;
  const main = useRef<HTMLElement>(null);
  const stale = stats.data?.stale ?? 0;
  const notices = useSyncExternalStore(noticeStore.subscribe, noticeStore.notices, noticeStore.notices);
  const authFailed = useSyncExternalStore(noticeStore.subscribe, noticeStore.authFailed, noticeStore.authFailed);
  const server = serverStatus(health.data, health.error, authFailed);

  return (
    <div className="shell">
      {/* the hash is the router's: the link moves the focus itself and leaves the address alone */}
      <a className="skip" href="#main" onClick={(e) => { e.preventDefault(); main.current?.focus(); }}>Skip to the screen</a>
      <aside className="rail" aria-label="Studio">
        {/* The product's name and mark: the operator UI is part of ActionGate and carries no separate brand */}
        <div className="brand"><span className="brand-mark" aria-hidden="true" /><b>ActionGate</b><span>Studio</span></div>
        {/* Partition toggles — the query scope of every screen; the union of the enabled ones is shown.
            Two groups, product and project: the metadata comes from the server's actiongate.sources.json `partitions` */}
        <div className="rail-sec" aria-label="Partitions">
          {(['product', 'project'] as const).map((kind) => {
            const ids = dom.all.filter((d) => (dom.meta[d]?.kind ?? 'project') === kind);
            if (ids.length === 0) return null;
            return (
              <div key={kind}>
                <span className="lbl">{kind === 'product' ? 'Product' : 'Projects'}</span>
                <div className="pts">
                  {ids.map((d) => {
                    const n = statsAll.data?.byDomain?.[d] ?? 0;
                    const m = dom.meta[d];
                    return <PartitionChip key={d} id={d} hue={hues.hue(d)} count={n} pressed={dom.isOn(d)} onToggle={() => toggleDomain(d)} title={`${m?.label ?? d} · ${n} nodes${m?.note ? `\n${m.note}` : ''}`} />;
                  })}
                </div>
              </div>
            );
          })}
          {dom.all.length === 0 && <span className={server.tone === 'ok' ? 'msg' : 'msg is-err'}>{server.tone === 'ok' ? 'Waiting for the server…' : server.text}</span>}
        </div>
        <nav className="nav" aria-label="Screens" ref={nav}>
          {groups.map((g) => (
            <div key={g} className="nav-g">
              <span className="lbl">{g}</span>
              {screens.filter((s) => s.group === g).map((s) => (
                <a key={s.id} href={`#/${s.id}`} aria-current={s.id === screen.id ? 'page' : undefined}>
                  <Icon name={s.icon} size={16} />{s.title}
                  {s.id === 'pipeline' && running.length > 0 && <span className="end" title={`running: ${running.map((r) => r.id).join(', ')}`}><StatusDot state="live" label={`${running.length} running`} />{running.length}</span>}
                  {s.id === 'nodes' && waiting.total > 0 && <span className="end" data-waits={waiting.total}><Need n={waiting.total} label={`${waiting.total === 1 ? 'node waits' : 'nodes wait'} for a person: ${waitWords(waiting)}`} /></span>}
                </a>
              ))}
            </div>
          ))}
        </nav>

        {/* The knowledge base in one look — the grade distribution of the active partitions, and what waits for a person */}
        <div className="kb" aria-label="Knowledge base summary">
          <div className="kb-top"><span className="lbl">KB</span><span className="mono">{total} <i>nodes</i> · {stats.data?.links ?? 0} <i>links</i></span></div>
          <div className={total ? 'kb-bar' : 'kb-bar is-empty'} role="img" aria-label={`Grade distribution: ${GRADES.map((g) => `${GRADE_LABEL[g]} ${byGrade[g] ?? 0}`).join(', ')}`}>
            {GRADES.map((g) => ((byGrade[g] ?? 0) > 0 ? <i key={g} className={g} style={{ flex: byGrade[g] }} title={`${g} ${byGrade[g]}`} /> : null))}
          </div>
          <div className="kb-leg">
            {GRADES.map((g) => <span key={g} className={(byGrade[g] ?? 0) === 0 ? 'is-zero' : undefined}><GradeGlyph grade={g} />{GRADE_LABEL[g]}<b>{byGrade[g] ?? 0}</b></span>)}
          </div>
          {(pending > 0 || reverify > 0 || stale > 0) && (
            <div className="kb-more">
              {waiting.total > 0 && <span className="lbl">Waits for a person</span>}
              {pending > 0 && <a className="kb-wait" data-wait="pending" href="#/nodes" title="Drafts and observed nodes nobody has reviewed: only a person promotes or rejects them, on the Nodes screen"><StatusDot state="wait" />{WAIT_LABEL.pending}<b>{pending}</b></a>}
              {reverify > 0 && <a className="kb-wait" data-wait="reverify" href="#/nodes" title="Nodes a person had verified whose source changed since: ingest wrote them again, and a person decides, on the Nodes screen"><StatusDot state="wait" />{WAIT_LABEL.reverify}<b>{reverify}</b></a>}
              {stale > 0 && <span title="Nodes whose source is gone"><StatusDot state="idle" />stale<b>{stale}</b></span>}
            </div>
          )}
        </div>

        {running.length > 0 && <div className="rail-run"><StatusDot state="live" /><span>running · {running.map((s) => s.id).join(', ')}</span></div>}
        <div className="rail-theme"><span className="lbl">Theme</span><ThemeControl /></div>
        <div className={server.tone === 'ok' ? 'srv' : 'srv is-err'} role="status">
          <StatusDot state={server.tone === 'ok' ? 'ok' : 'err'} />
          <span title={server.text}>{server.text}</span>
        </div>
      </aside>

      <main className="main" id="main" tabIndex={-1} ref={main}>
        {/* Failures stay visible until dismissed: an authentication problem first, then each failed action */}
        {(authFailed || notices.length > 0) && (
          <div className="notices" aria-live="polite">
            {authFailed && <Notice label="401">{UNAUTHORIZED_MESSAGE}</Notice>}
            {notices.map((n) => <Notice key={n.id} label={`${n.label} failed`} onDismiss={() => dismissNotice(n.id)}>{n.message}</Notice>)}
          </div>
        )}
        {screens.filter((s) => visited.current.has(s.id)).map((s) => {
          const Comp = s.component;
          return <div key={s.id} hidden={s.id !== screen.id} className={s.flow ? 'screen screen-flow' : 'screen'}><ErrorBoundary name={s.title}><Comp /></ErrorBoundary></div>;
        })}
      </main>
    </div>
  );
}
