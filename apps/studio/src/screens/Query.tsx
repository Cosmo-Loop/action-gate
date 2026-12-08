/**
 * Query — what the citation gate's retriever finds for a sentence, and which of the hits an answer could cite.
 *  · The search is the server's (GET /api/kb/query): the same BM25-lite (idf) retrieval the gate and the MCP server use, over
 *    the active partitions, at every grade. Rank and score are shown as returned.
 *  · The black column is the gate: it judges a citation of each hit, by the gate's own order. A node that is not VERIFIED is
 *    UNVERIFIED; a tier verdict (TIER_DENIED) is given only for the tiers the operator ticks, because the query route knows
 *    no audience; a node opened by a link that turns out stale is FABRICATED, as a citation of it would be (lib/cite.ts).
 *  · The normalised query tokens are shown, so "why did this (not) match" can be checked by eye.
 * Deep link: #/query/<query>
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api, type QueryHit } from '../lib/api';
import { citeCount, citeGloss, citeVerdict, emptySearch, markTokens, tiersOrNone, type CiteCode } from '../lib/cite';
import { domainQ, useDomains } from '../lib/domains';
import { WAITS, WAIT_LABEL, standingOf, waitsForPerson } from '../lib/review';
import { errorText } from '../lib/errors';
import { usePartitionHues } from '../lib/partitions';
import { go, useRoute } from '../lib/route';
import { MidEllipsis } from '../components/MidEllipsis';
import { useNarrow } from '../lib/useNarrow';
import { Button, Empty, GRADES, GradeGlyph, Icon, Loading, Note, Panel, PartitionChip, Ref, ScreenHeader, Select, Skeleton } from '../components';
import { NodeReader, ReaderLinks } from '../components/NodeReader';
import { VirtualList } from '../components/VirtualList';

const ROW = 88;
const ROW_NARROW = 164;

/** The gate's verdict on citing one node, as a badge for the gate column. */
export function CiteBadge({ code }: { code: CiteCode | null }) {
  if (!code) return <span className="vd"><Icon name="check" size={12} />Citable</span>;
  return (
    <span className="vd-row">
      <span className="vd vd-drop"><Icon name="cross" size={12} />Not citable</span>
      <span className="vd-code quiet" title={citeGloss(code)}>{code}</span>
      <span className="sr">: {citeGloss(code)}</span>
    </span>
  );
}

/** One hit: what the retriever returned on the left, the gate's verdict on the right. */
export function HitRow({ h, rank, max, hue, tokens, code }: { h: QueryHit; rank: number; max: number; hue: string; tokens: readonly string[]; code: CiteCode | null }) {
  return (
    <>
      <span className="qhit">
        <span className="qhit-rank mono" title="Rank, as returned">{rank}</span>
        <span className="qhit-score" title={`Score ${h.score}: idf-weighted token overlap (id counts twice, title and text once). Comparable within this result only`}>
          <span className="mono">{h.score.toFixed(2)}</span>
          <span className="qhit-bar" aria-hidden="true"><i style={{ width: `${max > 0 ? Math.max(2, (h.score / max) * 100) : 0}%` }} /></span>
        </span>
        <span className="qhit-main">
          <span className="qhit-l1"><GradeGlyph grade={h.grade} /><MidEllipsis className="qhit-id mono" text={h.id} /><PartitionChip id={h.domain} hue={hue} size="sm" /></span>
          <span className="qhit-l2"><MidEllipsis className="qhit-t" kind="title" text={h.title} /><span className="qhit-m" title={`Source ${h.source}`}>{h.type} · {h.tier || 'no tier'} · <span className="mono">{h.source.split(':')[0]}</span></span></span>
          <span className="qhit-s">{h.snippet ? markTokens(h.snippet, tokens).map((s, i) => (s.hit ? <mark key={i}>{s.text}</mark> : <span key={i}>{s.text}</span>)) : <i>no text</i>}</span>
        </span>
      </span>
      <span className="qgate"><CiteBadge code={code} /></span>
    </>
  );
}

export function Query() {
  const route = useRoute();
  const dom = useDomains();
  const hues = usePartitionHues();
  const narrow = useNarrow();
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [k, setK] = useState('20');
  const [grade, setGrade] = useState('');
  const [ticked, setTicked] = useState<string[]>([]); // the tiers an audience may cite, for the what-if of the gate column
  const [sel, setSel] = useState<string | null>(null);

  // route.rest arrives decoded (lib/route.ts decodes once); decoding again would break a query that contains '%'
  useEffect(() => { if (route.screen === 'query' && route.rest && route.rest !== q) { setText(route.rest); setQ(route.rest); } }, [route]); // eslint-disable-line react-hooks/exhaustive-deps

  const scope = domainQ(dom.param);
  const params = useMemo(() => ({ q, k, ...scope, ...(grade ? { grade } : {}) }), [q, k, dom.param, grade]); // eslint-disable-line react-hooks/exhaustive-deps
  const res = useQuery({ queryKey: ['query', params], queryFn: () => api.query(params), enabled: !!q.trim(), placeholderData: keepPreviousData });
  // nothing at this grade: the same query without the grade filter says whether other grades hold an answer
  const other = useQuery({ queryKey: ['query', { q, k: '1', ...scope }], queryFn: () => api.query({ q, k: '1', ...scope }), enabled: !!q.trim() && !!grade && res.data?.total === 0 });
  const stats = useQuery({ queryKey: ['stats', dom.param], queryFn: () => api.stats(scope) });
  // a few node titles of this knowledge base, offered as first queries
  const sample = useQuery({ queryKey: ['nodes', 'sample', dom.param], queryFn: () => api.nodes({ limit: '40', ...scope }), enabled: !q, staleTime: 60000 });
  const node = useQuery({ queryKey: ['node', sel], queryFn: () => api.node(sel!), enabled: !!sel, retry: false });

  const tierNames = useMemo(() => Object.keys(stats.data?.byTier ?? {}).sort(), [stats.data]);
  const tiers = tiersOrNone(ticked.filter((t) => tierNames.includes(t)));
  const hits = res.data?.hits ?? [];
  const tokens = res.data?.tokens ?? [];
  const max = hits[0]?.score ?? 0;
  const count = citeCount(hits, tiers);
  const examples = useMemo(() => {
    const seen = new Set<string>(); const out: string[] = [];
    for (const n of sample.data ?? []) { const t = n.title.replace(/[`*_#>]/g, '').trim(); if (n.type !== 'section' && t.length >= 8 && t.length <= 60 && !seen.has(t)) { seen.add(t); out.push(t); } if (out.length === 4) break; }
    return out;
  }, [sample.data]);

  const run = (v = text) => { const s = v.trim(); if (!s) return; setText(s); setQ(s); setSel(null); go('query', s); };
  const toggleTier = (t: string) => setTicked((x) => (x.includes(t) ? x.filter((y) => y !== t) : [...x, t]));
  const off = dom.all.filter((d) => !dom.active.includes(d));
  const detail = useRef<HTMLDivElement>(null);
  // on a narrow screen the node is under the hits: a click on a hit brings it into view
  const open = (id: string, via?: 'pointer' | 'key') => { setSel(id); if (narrow && via === 'pointer') requestAnimationFrame(() => detail.current?.scrollIntoView({ block: 'start' })); };
  const picked = node.data ? citeVerdict(node.data, tiers) : null;
  const standing = node.data ? standingOf(node.data) : null;
  const empty = emptySearch({ active: dom.active.length, off, tokens: tokens.length, grade, otherGrades: other.data?.total ?? 0 });

  return (
    <div className="scrn query">
      <ScreenHeader title="Query" wide>What the citation gate's retriever finds for a sentence, at every grade, and which of the hits an answer could cite. Lexical search: no model, no embeddings.</ScreenHeader>

      <form className="qbar" role="search" onSubmit={(e) => { e.preventDefault(); run(); }}>
        <Icon name="query" size={18} />
        <input className="qbar-in" value={text} onChange={(e) => setText(e.target.value)} aria-label="Query" placeholder="A sentence an answer might claim, a question, or an identifier" autoComplete="off" spellCheck={false} />
        <Button variant="primary" type="submit" loading={res.isFetching && !!q} disabled={!text.trim()}>Search</Button>
      </form>

      <div className="qopts">
        <div className="qtok" aria-label="Query tokens">
          <span className="lbl" title="The query as the retriever reads it: lower case, stop words and single characters dropped, light suffixes stripped, a code such as WO-311 kept whole">Tokens</span>
          {!res.data ? <span className="qtok-none">the retriever shows here how it read the query</span>
            : tokens.length === 0 ? <span className="qtok-none">none: only stop words or single characters were typed</span>
            : [...new Set(tokens)].map((t) => <Ref key={t}>{t}</Ref>)}
        </div>
        <div className="qset">
          <span className="qset-tiers" role="group" aria-label="Tiers the audience may cite">
            <span className="lbl" title="The gate drops a claim that cites a node outside the tiers its audience may cite (TIER_DENIED). The query route knows no audience, so tick the tiers to judge the hits against; none ticked means no restriction">Audience may cite</span>
            <button type="button" className="chip" aria-pressed={!tiers} onClick={() => setTicked([])}>any tier</button>
            {tierNames.map((t) => <button key={t} type="button" className="chip" aria-pressed={ticked.includes(t)} onClick={() => toggleTier(t)}>{t}</button>)}
          </span>
          <Select value={grade} onChange={setGrade} aria-label="Grade" options={[{ value: '', label: 'Every grade' }, ...GRADES.map((g) => ({ value: g, label: `${g} only` }))]} />
          <Select value={k} onChange={setK} aria-label="How many hits" options={['10', '20', '50', '100'].map((n) => ({ value: n, label: `top ${n}` }))} />
        </div>
      </div>

      <div className="qx">
        {/* ── what the retriever finds | what the gate would cite ── */}
        <section className="panel qres" aria-label="Results">
          <header className="qres-h">
            <div className="qres-find">
              <h2 className="lane-h">The retriever <b>finds</b></h2>
              <span className="lane-s">{res.data ? `${hits.length} of ${res.data.total} hit${res.data.total === 1 ? '' : 's'} · best first` : 'ranked by rare shared words'}</span>
            </div>
            <div className="qres-gate">
              <h2 className="lane-h">The gate <b>judges</b></h2>
              <span className="lane-s">a citation of each hit</span>
            </div>
          </header>
          <div className="qres-b">
            {!q ? (
              <div className="qlane">
                <Empty title="Search the way the gate does"
                  action={examples.length ? <div className="qex" role="group" aria-label="Titles from this knowledge base"><span className="lbl">Try a title from this knowledge base</span>{examples.map((e) => <button key={e} type="button" className="qex-b" onClick={() => run(e)}>{e}</button>)}</div> : undefined}>
                  Type what an answer might claim. The retriever splits it into tokens, weighs each by how rare it is, and ranks the nodes that share them: a match in the id counts twice, in the title and in the text once. Hits come at every grade, so you see what the knowledge base holds; the gate column says which of them an answer could rest on.
                </Empty>
                <div className="qgate qgate-legend">
                  <CiteBadge code={null} /><p>a VERIFIED node, in a tier the audience may cite</p>
                  <CiteBadge code="UNVERIFIED" /><p>{citeGloss('UNVERIFIED')}: only a person promotes, on the Nodes screen</p>
                  <CiteBadge code="TIER_DENIED" /><p>{citeGloss('TIER_DENIED')}</p>
                </div>
              </div>
            ) : res.isError ? (
              <div className="qlane"><Empty title="The search failed" action={<Button onClick={() => res.refetch()}>Try again</Button>}>{errorText(res.error)}</Empty><div className="qgate" /></div>
            ) : !res.data ? (
              <div className="qlane"><div><Skeleton lines={[64, 82, 48]} /><Skeleton lines={[58, 76, 52]} /></div><div className="qgate" /></div>
            ) : hits.length === 0 ? (
              <div className="qlane">
                <Empty title={empty.title} action={empty.showAll ? <Button onClick={() => setGrade('')}>Show every grade ({other.data?.total})</Button> : undefined}>{empty.text}</Empty>
                <div className="qgate"><span className="vd vd-none">Nothing to cite</span></div>
              </div>
            ) : (
              <VirtualList items={hits} rowHeight={narrow ? ROW_NARROW : ROW} keyOf={(h) => h.id} selected={sel} onSelect={(h, via) => open(h.id, via)} label="Hits" busy={res.isFetching} rowClass={() => 'qrow'}
                render={(h, i) => <HitRow h={h} rank={i + 1} max={max} hue={hues.hue(h.domain)} tokens={tokens} code={citeVerdict(h, tiers)} />} />
            )}
          </div>
          {res.data && hits.length > 0 && (
            <footer className="qres-f" role="status">
              <span className="mono">{count.citable} of {count.hits} citable{count.UNVERIFIED ? ` · ${count.UNVERIFIED} UNVERIFIED` : ''}{count.TIER_DENIED ? ` · ${count.TIER_DENIED} TIER_DENIED` : ''}</span>
              <span className="count" title="The query route knows no audience: the hits are judged against the tiers ticked above, and against none when none is ticked">{tiers ? `audience may cite ${tiers.join(', ')}` : 'audience: any tier'}</span>
            </footer>
          )}
        </section>

        {/* ── the node behind a hit ── */}
        <div className="qx-detail" ref={detail}>
        <Panel pad={false} title={node.data ? <MidEllipsis className="mono nd-id" text={node.data.id} /> : 'Node'}
          right={node.data && <ReaderLinks node={node.data} graph nodes />}>
          {!sel ? <Empty title="No node is open">Pick a hit to read the node behind it: its text, its source and its links.</Empty>
            : !node.data || node.data.id !== sel ? (node.isError ? <Empty title="This node could not be opened" action={<Button onClick={() => node.refetch()}>Try again</Button>}><span className="mono">{sel}</span>: {errorText(node.error)}</Empty> : <Loading>Loading {sel}</Loading>)
            : (
              <div className="nd"><div className="nd-read" key={node.data.id}>
                <NodeReader node={node.data} hue={hues.hue(node.data.domain)} hueOf={hues.hue} onOpen={setSel}>
                  {picked ? (
                    // the note is framed only when the node waits for a person, by the one definition (lib/review.ts); the way to
                    // the decision is the link in the panel's header
                    <Note person={!!standing && waitsForPerson(standing)}>
                      <b className="mono">{picked}</b> An answer could not cite this node: {citeGloss(picked)}.{standing && waitsForPerson(standing) ? ` It ${WAITS}: ${WAIT_LABEL[standing.kind]}.` : picked === 'UNVERIFIED' ? ' Nobody has to act: only a person promotes it, on the Nodes screen.' : ''}
                    </Note>
                  ) : <Note><b>Citable.</b> It is VERIFIED{tiers ? ` and its tier (${node.data.tier}) is one the audience may cite` : ''}: the gate accepts a claim that cites it when the claim shares enough words with its text. Numbers and meaning are not compared.</Note>}
                </NodeReader>
              </div></div>
            )}
        </Panel>
        </div>
      </div>
    </div>
  );
}
