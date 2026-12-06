/**
 * Nodes — list/search/detail + promotion queue (pending review = INFERRED/DRAFT; VERIFIED is the only human intervention point).
 * Deep link: #/nodes/<id>
 */
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { domainQ, useDomains } from '../lib/domains';
import { Btn, Empty, fmtDT, Grade, GRADE_COLOR, Input, Panel, Select } from '../components/ui';
import { go, useRoute } from '../lib/route';
import { confirmPromote, confirmUnverify, purgeMessage } from '../lib/confirm';

type Tab = 'all' | 'queue' | 'rejected' | 'reverify' | 'stale';

export function Nodes() {
  const qc = useQueryClient();
  const route = useRoute();
  const [tab, setTab] = useState<Tab>('all');
  const [q, setQ] = useState('');
  const [qd, setQd] = useState(''); // debounced search term (300ms) — avoids a full server search on every keystroke
  useEffect(() => { const t = setTimeout(() => setQd(q.trim()), 300); return () => clearTimeout(t); }, [q]);
  const [grade, setGrade] = useState('');
  const [tier, setTier] = useState('');
  const [type, setType] = useState(''); // narrows the review queue by type (rule, section, doc, …)
  const [showSrc, setShowSrc] = useState(false);
  const [srcLines, setSrcLines] = useState(400);
  const [sel, setSel] = useState<string | null>(null);

  // deep link (#/nodes/<id>) → select
  useEffect(() => { if (route.screen === 'nodes' && route.rest && route.rest !== sel) setSel(route.rest); }, [route]);

  const dom = useDomains();
  const stats = useQuery({ queryKey: ['stats', dom.param], queryFn: () => api.stats(domainQ(dom.param)) });
  const params = useMemo(() => {
    const p: Record<string, string> = { limit: '400', ...domainQ(dom.param) };
    if (qd) p.q = qd; if (tier) p.tier = tier; if (type) p.type = type;
    if (tab === 'stale') p.stale = 'true';
    else if (tab === 'reverify') p.reverify = 'true';
    else if (tab === 'rejected') p.review = 'rejected';
    else if (grade) p.grade = grade;
    return p;
  }, [qd, grade, tier, type, tab, dom.param]);
  const list = useQuery({ queryKey: ['nodes', params], queryFn: () => api.nodes(params) });
  const queue = useQuery({ queryKey: ['nodes', 'queue', dom.param, type, qd, tier], queryFn: async () => { const extra: Record<string, string> = { limit: '1000', review: 'open' /* rejected nodes leave the queue */, ...domainQ(dom.param) }; if (type) extra.type = type; if (qd) extra.q = qd; if (tier) extra.tier = tier; return [...(await api.nodes({ grade: 'INFERRED', ...extra })), ...(await api.nodes({ grade: 'DRAFT', ...extra }))]; } });
  const rows = tab === 'queue' ? queue.data : list.data;

  const node = useQuery({ queryKey: ['node', sel], queryFn: () => api.node(sel!), enabled: !!sel });
  const verify = useMutation({
    meta: { label: 'Promote to VERIFIED' },
    // the fingerprint of the node as shown — the server refuses the promotion (409 content-changed) if it changed since
    mutationFn: ({ id, expectedFingerprint }: { id: string; expectedFingerprint: string }) => api.verify(id, expectedFingerprint),
    onSettled: () => { ['node', 'nodes', 'stats', 'graph'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); },
  });
  const unverify = useMutation({
    meta: { label: 'Withdraw verification' },
    mutationFn: ({ id, expectedFingerprint, reason }: { id: string; expectedFingerprint: string; reason: string }) => api.unverify(id, expectedFingerprint, reason),
    onSettled: () => { ['node', 'nodes', 'stats', 'graph'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); },
  });
  const review = useMutation({
    meta: { label: 'Review' },
    mutationFn: ({ id, status, note }: { id: string; status: 'rejected' | 'none'; note?: string }) => api.review(id, status, note),
    onSuccess: () => { ['node', 'nodes', 'stats'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); },
  });
  const onReject = (id: string) => {
    const note = window.prompt('Rejection note (optional) — e.g. wrong rule, excessive caution. The node leaves the queue and is re-extracted when its source changes.', '');
    if (note === null) return;
    review.mutate({ id, status: 'rejected', note });
  };

  const [kept, setKept] = useState<number | null>(null); // VERIFIED nodes the last cleanup left in place
  const purge = useMutation({
    meta: { label: 'Delete stale' },
    mutationFn: () => api.purgeStale(domainQ(dom.param)),
    onSuccess: (r) => { setSel(null); setKept(r.keptVerified); ['node', 'nodes', 'stats', 'graph', 'orphans'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); },
  });
  const orphans = useQuery({ queryKey: ['orphans', dom.param], queryFn: () => api.orphans(domainQ(dom.param)), enabled: tab === 'stale' });
  const onPurge = () => {
    const n = stats.data?.stale ?? 0; const o = orphans.data?.total ?? 0;
    if (n + o > 0 && confirm(purgeMessage(n, o, orphans.data?.verified ?? 0))) purge.mutate();
  };

  const tiers = useMemo(() => Object.keys(stats.data?.byTier ?? {}).sort(), [stats.data]);
  const types = useMemo(() => Object.keys(stats.data?.byType ?? {}).sort(), [stats.data]);
  const src = useQuery({ queryKey: ['node-source', sel, srcLines], queryFn: () => api.nodeSource(sel!, 1, srcLines), enabled: !!sel && showSrc });
  const pending = Math.max(0, (stats.data?.byGrade?.INFERRED ?? 0) + (stats.data?.byGrade?.DRAFT ?? 0) - (stats.data?.rejected ?? 0));
  const select = (id: string) => { setSel(id); go('nodes', id); };

  return (
    <>
      <div className="flex items-center gap-3 shrink-0">
        <h1 className="text-[15px] font-semibold tracking-tight">Nodes</h1>
        <span className="text-[11px] text-muted">the method determines the grade; only a person promotes to VERIFIED · pending review <span className="mono" style={{ color: pending ? 'var(--color-orange)' : undefined }}>{pending}</span></span>
      </div>
      <div className="grid grid-cols-[minmax(340px,2fr)_3fr] gap-3 flex-1 min-h-0">
        {/* List */}
        <Panel pad={false}
          title={<span className="flex gap-1">
            {([['all', 'All'], ['queue', `Pending ${pending}`], ['rejected', `Rejected ${stats.data?.rejected ?? 0}`], ['reverify', `Re-verify ${stats.data?.reverify ?? 0}`], ['stale', `stale ${stats.data?.stale ?? 0}`]] as [Tab, string][]).map(([t, l]) => (
              <button key={t} onClick={() => setTab(t)} className={`px-2 h-6 rounded-sm text-[11px] ${tab === t ? 'bg-bg3 text-ink' : 'text-muted hover:text-ink'}`}>{l}</button>
            ))}
          </span>}
          right={<span className="flex items-center gap-2">
            {tab === 'stale' && ((stats.data?.stale ?? 0) + (orphans.data?.total ?? 0)) > 0 && <Btn size="sm" tone="danger" onClick={onPurge} disabled={purge.isPending} title={`Delete all stale nodes + orphan nodes in the active partitions${orphans.data?.total ? `\norphans: ${Object.entries(orphans.data.bySource).map(([k, v]) => `${k} ${v}`).join(', ')}` : ''}`}>Delete stale {stats.data?.stale}{orphans.data?.total ? ` + orphans ${orphans.data.total}` : ''}</Btn>}
            {tab === 'stale' && kept ? <span className="mono text-[10px] text-green" title="The cleanup never deletes VERIFIED nodes">kept {kept} VERIFIED</span> : null}
            {(tab === 'queue' ? queue.isFetching : list.isFetching) && <span className="text-[10px] text-amber animate-pulse">Searching…</span>}
            <span className="mono text-[10px] text-dim">{rows?.length ?? 0}</span>
          </span>}>
          <div className="flex flex-col h-full">
            <div className="flex gap-2 p-2 border-b border-line shrink-0">
              <Input value={q} onChange={setQ} placeholder="Search (id · title · body)" className="flex-1 min-w-0" />
              {tab === 'all' && <Select value={grade} onChange={setGrade} options={[{ value: '', label: 'All grades' }, ...Object.keys(GRADE_COLOR).map((g) => ({ value: g, label: g }))]} />}
              <Select value={type} onChange={setType} options={[{ value: '', label: 'All types' }, ...types.map((t) => ({ value: t, label: t }))]} />
              <Select value={tier} onChange={setTier} options={[{ value: '', label: 'All tiers' }, ...tiers.map((t) => ({ value: t, label: t }))]} />
            </div>
            <div className={`flex-1 overflow-auto ${(tab === 'queue' ? queue.isFetching : list.isFetching) ? 'opacity-60' : ''}`}>
              {rows?.map((n) => (
                <button key={n.id} onClick={() => select(n.id)}
                  className={`w-full text-left px-3 py-1.5 border-b border-line/60 flex items-center gap-2 ${sel === n.id ? 'bg-bg3' : 'hover:bg-bg2'}`}>
                  <Grade g={n.grade} small />
                  <span className="min-w-0 flex-1">
                    <span className="block mono text-[11px] truncate text-ink">{n.id}</span>
                    <span className="block text-[11px] text-muted truncate">{n.title}</span>
                  </span>
                  {n.rejected && <span className="mono text-[10px] text-red">rejected</span>}
                  {n.stale && <span className="mono text-[10px] text-stale">stale</span>}
                  <span className="mono text-[10px] text-dim">{n.links}↗</span>
                </button>
              ))}
              {rows && rows.length === 0 && <Empty>{tab === 'queue' ? 'No nodes pending review — they accumulate here once observation/LLM extractors are attached' : tab === 'reverify' ? 'Nothing to re-verify — nodes whose source changed after verification show up here' : 'No results'}</Empty>}
            </div>
          </div>
        </Panel>

        {/* Detail */}
        <Panel pad={false} title={node.data ? <span className="mono">{node.data.id}</span> : 'Node detail'}
          right={node.data && <>
            <Grade g={node.data.grade} />
            {node.data.stale && <span className="mono text-[10px] text-stale">stale</span>}
            <Btn size="sm" tone="ghost" onClick={() => setShowSrc((v) => !v)} title="Expand the source unit's original text (the source file or document) below the draft — review against the original">{showSrc ? 'Hide source' : 'View source'}</Btn>
            <Btn size="sm" tone="ghost" onClick={() => go('graph', node.data.id)} title="Focus in the graph">Graph ◎</Btn>
            {node.data.grade !== 'VERIFIED' && !node.data.stale && (
              <Btn size="sm" tone="verify" disabled={verify.isPending} onClick={() => confirmPromote(node.data, (req) => verify.mutate(req))} title="Human verification — ingest can no longer overwrite it (asks first)">Promote to VERIFIED</Btn>
            )}
            {node.data.grade === 'VERIFIED' && node.data.meta?.verifiedFrom && (
              <Btn size="sm" tone="ghost" disabled={unverify.isPending} onClick={() => confirmUnverify(node.data, (req) => unverify.mutate(req))} title="Return the node to the grade it had before it was promoted (reason required, recorded in the node)">Withdraw verification</Btn>
            )}
            {node.data.grade !== 'VERIFIED' && !node.data.stale && !node.data.meta?.review && (
              <Btn size="sm" tone="danger" disabled={review.isPending} onClick={() => onReject(node.data.id)} title="Remove a wrong draft from the queue (note recorded). Incremental runs leave it alone; when the source changes it returns as a new draft">Reject</Btn>
            )}
            {node.data.meta?.review?.status === 'rejected' && (
              <Btn size="sm" tone="ghost" disabled={review.isPending} onClick={() => review.mutate({ id: node.data.id, status: 'none' })} title="Undo rejection — back to the review queue">Unreject</Btn>
            )}
          </>}>
          {!node.data ? <Empty>{sel && node.isLoading ? 'Loading…' : sel && node.isError ? `Node not found: ${sel}` : 'Select a node'}</Empty> : (
            <div className="h-full overflow-auto p-3 space-y-3 rise">
              <div>
                <div className="text-[14px] font-medium">{node.data.title}</div>
                <div className="text-[11px] text-muted mono">{node.data.domain} · {node.data.type} · {node.data.tier} · {fmtDT(node.data.updatedAt)}</div>
              </div>
              <dl className="grid grid-cols-[92px_1fr] gap-y-1 text-[11px] mono">
                <dt className="text-dim">source</dt><dd className="truncate">{node.data.provenance.sourceId}:{node.data.provenance.unitKey}</dd>
                <dt className="text-dim">method</dt><dd>{node.data.provenance.method} <span className="text-dim">· {fmtDT(node.data.provenance.capturedAt)}</span></dd>
                <dt className="text-dim">source unit</dt><dd className="truncate text-muted" title="Fingerprint of the source unit the node was extracted from">{node.data.provenance.fingerprint}</dd>
                <dt className="text-dim">content</dt><dd className="truncate text-muted" title="Fingerprint of the node as shown here — promotion sends it, and the server refuses when the node changed since">{node.data.fingerprint}</dd>
                {node.data.provenance.evidence && <><dt className="text-dim">evidence</dt><dd className="whitespace-pre-wrap text-muted">{typeof node.data.provenance.evidence === 'string' ? node.data.provenance.evidence : JSON.stringify(node.data.provenance.evidence)}</dd></>}
                {node.data.meta?.review?.status === 'rejected' && <><dt className="text-dim">rejected</dt><dd className="text-red">{node.data.meta.review.by} · {fmtDT(node.data.meta.review.at)}{node.data.meta.review.note ? ` — ${node.data.meta.review.note}` : ''}</dd></>}
                {node.data.verifiedBy && <><dt className="text-dim">verified</dt><dd className="text-green">{node.data.verifiedBy} · {fmtDT(node.data.verifiedAt)}</dd></>}
                {node.data.meta?.reverify && <><dt className="text-dim">re-verify</dt><dd className="text-orange">demoted because the source changed — previously verified by {node.data.meta.reverify.previousVerifiedBy} · {fmtDT(node.data.meta.reverify.previousVerifiedAt)}</dd></>}
                <dt className="text-dim">file</dt><dd className="truncate text-muted">{node.data.path}</dd>
              </dl>
              <pre className="whitespace-pre-wrap rounded-md border border-line bg-bg0 p-3 text-[11px] leading-[17px] max-h-[42vh] overflow-auto">{node.data.body}</pre>
              {showSrc && (
                <div>
                  <div className="text-[11px] text-dim mb-1 mono flex items-center gap-2">source {src.data ? `${src.data.sourceId}:${src.data.key} · lines ${src.data.offset}~${src.data.offset + src.data.count - 1}/${src.data.totalLines}` : src.isError ? '' : 'Loading…'}
                    {src.data?.hasMore && <Btn size="sm" tone="ghost" onClick={() => setSrcLines((n) => n + 400)}>More +400</Btn>}
                  </div>
                  {src.isError && <div className="text-[11px] text-red">{String((src.error as any)?.message || src.error)}</div>}
                  {src.data && <pre className="whitespace-pre rounded-md border border-line bg-bg0 p-3 text-[11px] leading-[16px] max-h-[48vh] overflow-auto">{src.data.text}</pre>}
                </div>
              )}
              <div className="grid grid-cols-2 gap-3 text-[11px]">
                <div>
                  <div className="text-dim mb-1">links → {node.data.links?.length ?? 0}</div>
                  {node.data.links?.map((l: any) => <button key={l.to} onClick={() => select(l.to)} className="block mono truncate max-w-full hover:text-amber"><span className="text-dim">{l.rel}</span> {l.to}</button>)}
                </div>
                <div>
                  <div className="text-dim mb-1">backlinks ← {node.data.backlinks?.length ?? 0}</div>
                  {node.data.backlinks?.map((b: any) => <button key={b.id} onClick={() => select(b.id)} className="block mono truncate max-w-full hover:text-amber"><span className="text-dim">{b.rel}</span> {b.id}</button>)}
                </div>
              </div>
            </div>
          )}
        </Panel>
      </div>
    </>
  );
}
