/**
 * Query console — the same BM25-lite (idf) ranked search consumers (citation gate, MCP) see, over the union of active partitions.
 *  · Shows the normalized query tokens so "why did this (not) match" can be checked by eye.
 *  · The grade filter (VERIFIED only) tests whether the citable facts alone answer the question.
 *  · Clicking a hit shows the node body on the right. Deep link #/query/<query>.
 */
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { domainQ, useDomains } from '../lib/domains';
import { Btn, Empty, fmtDT, Grade, GRADE_COLOR, Input, Panel, Select } from '../components/ui';
import { go, useRoute } from '../lib/route';

export function Query() {
  const route = useRoute();
  const dom = useDomains();
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [k, setK] = useState('20');
  const [grade, setGrade] = useState('');
  const [sel, setSel] = useState<string | null>(null);

  // route.rest arrives decoded (lib/route.ts decodes once); decoding again would break a query that contains '%'
  useEffect(() => { if (route.screen === 'query' && route.rest && route.rest !== q) { setText(route.rest); setQ(route.rest); } }, [route]);

  const params = useMemo(() => ({ q, k, ...domainQ(dom.param), ...(grade ? { grade } : {}) }), [q, k, dom.param, grade]);
  const res = useQuery({ queryKey: ['query', params], queryFn: () => api.query(params), enabled: !!q.trim() });
  const node = useQuery({ queryKey: ['node', sel], queryFn: () => api.node(sel!), enabled: !!sel });
  const max = res.data?.hits[0]?.score || 1;

  const run = () => { const v = text.trim(); if (!v) return; setQ(v); setSel(null); go('query', v); };

  return (
    <>
      <div className="flex items-center gap-3 shrink-0">
        <h1 className="text-[15px] font-semibold tracking-tight">Query</h1>
        <span className="text-[11px] text-muted">same search as the citation gate and MCP (BM25-lite idf) · active partitions {dom.active.join(', ') || 'none'}</span>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') run(); }} placeholder="Natural language or an identifier — e.g. ExcelImportPopup header row / order status transition"
          className="flex-1 h-8 rounded-md border border-line bg-bg0 px-3 text-[13px] text-ink placeholder:text-dim outline-none focus:border-amber/60" />
        <Select value={grade} onChange={setGrade} options={[{ value: '', label: 'All grades' }, ...Object.keys(GRADE_COLOR).map((g) => ({ value: g, label: `${g} only` }))]} />
        <Select value={k} onChange={setK} options={['10', '20', '50', '100'].map((n) => ({ value: n, label: `top ${n}` }))} />
        <Btn tone="primary" onClick={run}>Search</Btn>
      </div>
      {res.data && (
        <div className="flex items-center gap-2 text-[11px] text-muted shrink-0">
          <span>tokens</span>
          {res.data.tokens.map((t) => <span key={t} className="mono px-1.5 h-5 inline-flex items-center rounded-sm border border-line bg-bg2 text-ink">{t}</span>)}
          {res.data.tokens.length === 0 && <span className="text-dim">(none — only stop words / single characters)</span>}
          <span className="ml-auto mono">{res.data.total} hits</span>
        </div>
      )}
      <div className="grid grid-cols-[minmax(380px,2fr)_3fr] gap-3 flex-1 min-h-0">
        <Panel pad={false} title="Results" right={<span className="mono text-[10px] text-dim">{res.data?.hits.length ?? 0}</span>}>
          <div className="h-full overflow-auto">
            {!q && <Empty>Type a query and press Enter</Empty>}
            {q && res.isLoading && <Empty>Searching…</Empty>}
            {res.data && res.data.hits.length === 0 && <Empty>No results — try other tokens or widen the partition/grade filters</Empty>}
            {res.data?.hits.map((h, i) => (
              <button key={h.id} onClick={() => setSel(h.id)} className={`w-full text-left px-3 py-2 border-b border-line/60 ${sel === h.id ? 'bg-bg3' : 'hover:bg-bg2'}`}>
                <div className="flex items-center gap-2">
                  <span className="mono text-[10px] text-dim w-5 text-right">{i + 1}</span>
                  <Grade g={h.grade} small />
                  <span className="mono text-[10px] text-muted border border-line rounded-sm px-1 leading-4">{h.domain}</span>
                  <span className="mono text-[11px] text-ink truncate flex-1">{h.id}</span>
                  <span className="mono text-[10px] text-amber tabular-nums">{h.score}</span>
                </div>
                <div className="ml-7 mt-0.5 h-0.5 rounded-sm bg-bg3 overflow-hidden"><span className="block h-full bg-amber/60" style={{ width: `${(h.score / max) * 100}%` }} /></div>
                <div className="ml-7 mt-1 text-[11px] text-muted truncate">{h.title} <span className="text-dim">· {h.tier}/{h.type}</span></div>
                {h.snippet && <div className="ml-7 text-[11px] text-dim truncate">{h.snippet}</div>}
              </button>
            ))}
          </div>
        </Panel>
        <Panel pad={false} title={node.data ? <span className="mono">{node.data.id}</span> : 'Node'}
          right={node.data && <><Grade g={node.data.grade} /><Btn size="sm" tone="ghost" onClick={() => go('graph', node.data.id)}>View in graph ◎</Btn><Btn size="sm" tone="ghost" onClick={() => go('nodes', node.data.id)}>Open in Nodes ↗</Btn></>}>
          {!node.data ? <Empty>{sel && node.isLoading ? 'Loading…' : 'Select a result to see its body'}</Empty> : (
            <div className="h-full overflow-auto p-3 space-y-3 rise">
              <div>
                <div className="text-[14px] font-medium">{node.data.title}</div>
                <div className="text-[11px] text-muted mono">{node.data.domain} · {node.data.type} · {node.data.tier} · {node.data.provenance?.sourceId}:{node.data.provenance?.unitKey} · {fmtDT(node.data.updatedAt)}</div>
              </div>
              <pre className="whitespace-pre-wrap rounded-md border border-line bg-bg0 p-3 text-[11px] leading-[17px] max-h-[55vh] overflow-auto">{node.data.body}</pre>
              <div className="grid grid-cols-2 gap-3 text-[11px]">
                <div>
                  <div className="text-dim mb-1">links → {node.data.links?.length ?? 0}</div>
                  {node.data.links?.map((l: any) => <button key={l.to} onClick={() => setSel(l.to)} className="block mono truncate max-w-full hover:text-amber"><span className="text-dim">{l.rel}</span> {l.to}</button>)}
                </div>
                <div>
                  <div className="text-dim mb-1">backlinks ← {node.data.backlinks?.length ?? 0}</div>
                  {node.data.backlinks?.map((b: any) => <button key={b.id} onClick={() => setSel(b.id)} className="block mono truncate max-w-full hover:text-amber"><span className="text-dim">{b.rel}</span> {b.id}</button>)}
                </div>
              </div>
            </div>
          )}
        </Panel>
      </div>
    </>
  );
}
