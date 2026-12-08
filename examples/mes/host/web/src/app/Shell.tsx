import { useContext, useEffect, useMemo, useState } from 'react';
import { api, type Me, type Catalog } from '../lib/api';
import { LangCtx, useUI, type Glossary, type Lang } from '../lib/i18n';
import { WorkOrders } from '../screens/WorkOrders';
import { LotTrace } from '../screens/LotTrace';
import { LinePerf } from '../screens/LinePerf';
import { Records } from '../screens/Records';
import { CopilotPanel } from '../copilot/CopilotPanel';
import { Badge } from '../components/ui';

const SCREENS = [{ code: 'PRD-010', menu: 'PRD' }, { code: 'PRD-020', menu: 'PRD' }, { code: 'PRD-030', menu: 'PRD' }, { code: 'SYS-900', menu: 'SYS' }];
const hashScreen = () => location.hash.replace('#', '') || 'PRD-010';

export function Shell() {
  const [me, setMe] = useState<Me | null>(null);
  const [cat, setCat] = useState<Catalog | null>(null);
  const [g, setG] = useState<Glossary>({});
  const [lang, setLangState] = useState<Lang>(() => (localStorage.getItem('mes.lang') as Lang) || 'en');
  const [screen, setScreen] = useState(hashScreen());
  const [copilot, setCopilot] = useState(true);
  const [tick, setTick] = useState(0); // bumps when something executed → screens refetch
  const [err, setErr] = useState<string | null>(null);
  const setLang = (l: Lang) => { localStorage.setItem('mes.lang', l); setLangState(l); };
  useEffect(() => { Promise.all([api.me(), api.catalog(), api.glossary()]).then(([m, c, gl]) => { setMe(m); setCat(c); setG(gl); setErr(null); }).catch((e) => setErr(`host unreachable — ${String((e as Error).message)}`)); }, []);
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  useEffect(() => { const h = () => setScreen(hashScreen()); addEventListener('hashchange', h); return () => removeEventListener('hashchange', h); }, []);
  const ctx = useMemo(() => ({ lang, g, setLang }), [lang, g]);
  const switchUser = async (u: string) => { try { await api.switchUser(u); setMe(await api.me()); setTick((t) => t + 1); } catch (e) { setErr(String((e as Error).message)); } };
  const known = SCREENS.some((s) => s.code === screen);
  const line = me?.lines.includes('*') ? 'L1' : me?.lines[0] ?? 'L1';
  const screenCtx = { screen, line, today: me?.today };
  return (
    <LangCtx.Provider value={ctx}>
      <div className="flex h-screen">
        <Sidebar cat={cat} screen={screen} />
        <div className="flex-1 flex flex-col min-w-0">
          <TopBar me={me} onUser={switchUser} onCopilot={() => setCopilot((v) => !v)} copilot={copilot} />
          <div className="flex-1 flex min-h-0">
            <main className="flex-1 overflow-auto p-4 space-y-3">
              {err && <div role="alert" className="rounded-md border border-refuse-line bg-refuse-wash text-refuse-text px-3 py-2 text-[13px]">{err}</div>}
              {!me && !err && <div className="text-muted">connecting…</div>}
              {me && !known && <div className="text-muted">unknown screen <span className="mono">{screen}</span> — <a className="text-ink underline" href="#PRD-010">PRD-010</a></div>}
              {me && screen === 'PRD-010' && <WorkOrders key={me.id} me={me} tick={tick} onChanged={() => setTick((t) => t + 1)} />}
              {me && screen === 'PRD-020' && <LotTrace key={me.id} me={me} tick={tick} onChanged={() => setTick((t) => t + 1)} />}
              {me && screen === 'PRD-030' && <LinePerf key={me.id} me={me} tick={tick} onChanged={() => setTick((t) => t + 1)} />}
              {me && screen === 'SYS-900' && <Records tick={tick} />}
            </main>
            {copilot && me && <CopilotPanel key={me.id} context={screenCtx} onExecuted={() => setTick((t) => t + 1)} />}
          </div>
        </div>
      </div>
    </LangCtx.Provider>
  );
}

function Sidebar({ cat, screen }: { cat: Catalog | null; screen: string }) {
  const t = useUI();
  const menuLabel = useMenuLabel();
  return (
    <aside className="w-56 shrink-0 border-r border-line bg-card flex flex-col">
      <div className="h-12 px-4 flex items-center gap-2 border-b border-line"><span className="h-5 w-5 rounded bg-block" /><h1 className="font-semibold text-[14px]">Reference MES</h1></div>
      <nav className="flex-1 overflow-auto py-2">
        {(cat?.menus ?? []).map((m) => {
          const screens = SCREENS.filter((s) => s.menu === m.code); const active = screens.length > 0; const actions = cat?.actions.filter((a) => a.menu === menuPrefix(m.code)).length ?? 0;
          return (
            <div key={m.code} className="px-2 py-1">
              <div className={`px-2 py-1 text-[11px] uppercase tracking-wide ${active ? 'text-ink font-semibold' : 'text-dim'}`} title={active ? '' : t('noScreen')}>{menuLabel(m.code)}{!active && <span className="ml-1 text-dim normal-case tracking-normal">· {actions} actions</span>}</div>
              {screens.map((s) => <a key={s.code} href={`#${s.code}`} className={`block rounded px-2 py-1 text-[13px] ${screen === s.code ? 'bg-block text-on-block font-medium' : 'hover:bg-raised'}`}>{s.code} · <ScreenLabel code={s.code} /></a>)}
            </div>
          );
        })}
      </nav>
      <div className="p-3 text-[11px] text-dim border-t border-line">ActionGate reference host · demo identity</div>
    </aside>
  );
}
const MENU_PREFIX: Record<string, string> = { PRD: 'Wo', QC: 'Insp', EQP: 'Eqp', MAT: 'Mat', SHP: 'Ship', PLN: 'Plan', SYS: 'Role', SOP: 'Sop', MST: 'Mst', MON: 'Mon' };
const menuPrefix = (code: string) => MENU_PREFIX[code] ?? code;
function useMenuLabel() { const { lang, g } = useLangGlossary(); return (code: string) => g.menu?.[code]?.[lang] ?? code; }
function ScreenLabel({ code }: { code: string }) { const { lang, g } = useLangGlossary(); return <>{g.screen?.[code]?.[lang] ?? code}</>; }
function useLangGlossary() { return useContext(LangCtx); }

function TopBar({ me, onUser, onCopilot, copilot }: { me: Me | null; onUser: (u: string) => void; onCopilot: () => void; copilot: boolean }) {
  const { lang, setLang } = useLangGlossary(); const t = useUI();
  return (
    <header className="h-12 shrink-0 border-b border-line bg-card flex items-center gap-3 px-4">
      <span className="text-[12px] text-muted">{t('user')}</span>
      <select aria-label={t('user')} value={me?.id ?? ''} onChange={(e) => onUser(e.target.value)} className="rounded-md border border-ctl bg-card px-2 py-1 text-[13px]">
        {(me?.users ?? []).map((u) => <option key={u.id} value={u.id}>{u.name} · {u.roles.join(',')} · {u.lines.join(',')}</option>)}
      </select>
      <span className="text-[11px] text-dim">(demo: switching identity; a real host uses its login)</span>
      <span className="ml-auto text-[12px] text-muted">{t('model')} <Badge tone={me?.model.startsWith('demo') ? 'dim' : 'ink'}>{me?.model ?? '…'}</Badge></span>
      <span className="text-[12px] text-muted">today <span className="mono">{me?.today}</span></span>
      <button onClick={() => setLang(lang === 'en' ? 'ko' : 'en')} className="rounded-md border border-ctl px-2 py-1 text-[12px]">{lang === 'en' ? '한국어' : 'English'}</button>
      <button onClick={onCopilot} aria-pressed={copilot} className={`rounded-md border px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[0.05em] ${copilot ? 'border-block bg-block text-on-block' : 'border-ctl'}`}>{t('copilot')}</button>
    </header>
  );
}
