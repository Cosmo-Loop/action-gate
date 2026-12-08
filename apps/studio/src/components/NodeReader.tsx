/**
 * NodeReader — one knowledge node, laid out for reading: its title and what it is (grade, type, tier, partition), its text,
 * where it came from, what it links to and what links to it, and what happened to it. The Nodes screen puts the decision
 * card under it; the Query screen shows it for a search hit, the Graph screen for the selected node: one reader, the same
 * fields in the same order on all three.
 *
 * Everything is the node's own data (GET /api/kb/nodes/<id>). The lines ingest writes at the top of a text (path, type,
 * words) repeat the fields below, so they are folded under "source header". The source unit's text is fetched only when
 * asked for, so a reviewer can read the original beside the node.
 */
import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, type NodeDetail } from '../lib/api';
import { errorText } from '../lib/errors';
import { DECISION_WORDS, historyOf, sourceRef, splitHeader, standingOf, waitsForPerson } from '../lib/review';
import { Button } from './Button';
import { GradeBadge } from './Grade';
import { Icon } from './Icon';
import { MidEllipsis } from './MidEllipsis';
import { ScreenLink } from './ScreenLink';
import { PartitionChip } from './PartitionChip';
import { Loading, Note } from './States';
import { Tag } from './Tag';
import { fmtDT } from './ui';

const LINKS_SHOWN = 12;
const SOURCE_STEP = 400;

function LinkList({ title, arrow, items, hueOf, onOpen, canOpen }: {
  title: string; arrow: string; items: { id: string; rel: string; domain?: string; title?: string }[]; hueOf?: (d: string) => string; onOpen: (id: string) => void; canOpen?: (id: string) => boolean;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, LINKS_SHOWN);
  return (
    <div className="nr-links">
      <div className="nr-sec-h"><span className="lbl">{title} {arrow}</span><span className="count">{items.length}</span></div>
      {items.length === 0 ? <p className="nr-none">none</p> : (
        <ul>
          {shown.map((l) => {
            const inner = <><span className="rel">{l.rel}</span>{l.domain && hueOf ? <span className="sw" style={{ background: hueOf(l.domain) }} title={l.domain} /> : null}<MidEllipsis className="id" text={l.id} title={l.title ? `${l.id}\n${l.title}` : l.id} /></>;
            return (
              <li key={`${l.rel}:${l.id}`}>
                {!canOpen || canOpen(l.id)
                  ? <button type="button" className="nr-link" onClick={() => onOpen(l.id)}>{inner}</button>
                  : <span className="nr-link is-out" title="Not among the nodes in view here: its partition is switched off in the rail">{inner}</span>}
              </li>
            );
          })}
        </ul>
      )}
      {items.length > LINKS_SHOWN && <button type="button" className="lnk nr-more" onClick={() => setAll((v) => !v)} aria-expanded={all}>{all ? 'show fewer' : `show all ${items.length}`}</button>}
    </div>
  );
}

/** Where the node stands for a person, for a screen that reads a node but decides nothing: the decision is on Nodes. */
export function StandingNote({ node }: { node: NodeDetail }) {
  const st = standingOf(node);
  if (waitsForPerson(st)) return <Note person><b>{DECISION_WORDS[st.kind]}.</b> {st.kind === 'reverify' ? `Its source changed after ${st.previousBy ? `${st.previousBy} verified it` : 'it was verified'}${st.previousAt ? ` (${fmtDT(st.previousAt)})` : ''}, so ingest wrote it again as ${node.grade}.` : `${node.grade === 'DRAFT' ? 'A model wrote it' : 'It was observed'}, and nobody has reviewed it.`} A person decides, on the Nodes screen.</Note>;
  return <Note>{st.kind === 'verified' ? 'A person verified it. A verification is withdrawn on the Nodes screen, with a reason.' : st.kind === 'rejected' ? 'A person rejected this draft. It is out of the review queue.' : st.kind === 'stale' ? 'Its source is gone: it is neither retrieved nor cited.' : 'Nobody has to act. Only a person promotes a node to VERIFIED, on the Nodes screen.'}</Note>;
}

/** The way from a reader to the node's own screens: one wording, and "Review" only when the node waits for a person. */
export function ReaderLinks({ node, graph, nodes }: { node: NodeDetail; graph?: boolean; nodes?: boolean }) {
  return <>{graph ? <ScreenLink to="graph" id={node.id} quiet /> : null}{nodes ? <ScreenLink to="nodes" id={node.id} quiet review={waitsForPerson(standingOf(node))} /> : null}</>;
}

export function NodeReader({ node, hue, hueOf, onOpen, canOpen, children }: {
  node: NodeDetail; /** the hue of the node's partition */ hue: string; /** hue of another partition, for backlinks */ hueOf?: (d: string) => string;
  onOpen: (id: string) => void; /** false for a linked node this screen cannot open (it is not in view): it is listed, not a button */ canOpen?: (id: string) => boolean;
  /** a line under the tags: what the screen has to say about this node */ children?: ReactNode;
}) {
  const [whole, setWhole] = useState(false);
  const [showHead, setShowHead] = useState(false);
  const [showSrc, setShowSrc] = useState(false);
  const [srcLines, setSrcLines] = useState(SOURCE_STEP);
  const src = useQuery({ queryKey: ['node-source', node.id, srcLines], queryFn: () => api.nodeSource(node.id, 1, srcLines), enabled: showSrc, retry: false });
  const p = node.provenance;
  const { header, text } = splitHeader(node.body ?? '');
  const lines = text ? text.split('\n').length : 0;
  const standing = standingOf(node).kind;
  const history = historyOf(node);
  const evidence = p?.evidence === undefined || p.evidence === null || p.evidence === '' ? null : typeof p.evidence === 'string' ? p.evidence : JSON.stringify(p.evidence);

  return (
    <div className="nr">
      <header className="nr-head">
        <h3 className="nr-title" title={node.title || node.id}>{node.title || node.id}</h3>
        <div className="nr-tags">
          <GradeBadge grade={node.grade} />
          <Tag title="Type">{node.type}</Tag>
          <Tag title="Tier: who may read and cite it">{node.tier || 'no tier'}</Tag>
          <PartitionChip id={node.domain} hue={hue} size="sm" title={`Partition ${node.domain}`} />
          {node.stale && <Tag dashed title="The source of this node is gone: it is neither retrieved nor cited">stale</Tag>}
          {standing === 'rejected' && <Tag dashed title="A person rejected this draft; the note is on the node">rejected</Tag>}
        </div>
        {children}
      </header>

      <section className="nr-sec" aria-label="Text">
        <div className="nr-sec-h">
          <span className="lbl">Text</span><span className="count">{lines} line{lines === 1 ? '' : 's'}</span>
          {header.length > 0 && <button type="button" className="lnk nr-more" onClick={() => setShowHead((v) => !v)} aria-expanded={showHead} title="The lines ingest wrote at the top of this text: they repeat the fields under Source">source header</button>}
          {lines > 24 && <button type="button" className="lnk nr-more" onClick={() => setWhole((v) => !v)} aria-expanded={whole}>{whole ? 'fold' : 'unfold the whole text'}</button>}
        </div>
        {showHead && header.length > 0 && <pre className="nr-headlines" aria-label="Source header">{header.join('\n')}</pre>}
        <pre className={whole ? 'well nr-body is-whole' : 'well nr-body'} tabIndex={0} aria-label="Node text">{text || '(empty)'}</pre>
      </section>

      <section className="nr-sec" aria-label="Source">
        <div className="nr-sec-h">
          <span className="lbl">Source</span>
          <Button size="sm" variant="ghost" pressed={showSrc} onClick={() => setShowSrc((v) => !v)} title="Show the text of the source unit this node was extracted from, to read it against the original">Source text</Button>
        </div>
        <dl className="nr-facts">
          <dt>unit</dt><dd className="mono"><MidEllipsis text={sourceRef(p)} /></dd>
          <dt>method</dt><dd><span className="mono">{p?.method ?? 'unknown'}</span>{p?.capturedAt ? <span className="dim"> · captured {fmtDT(p.capturedAt)}</span> : null}</dd>
          {evidence ? <><dt>evidence</dt><dd className="wrap">{evidence}</dd></> : null}
          <dt>file</dt><dd className="mono"><MidEllipsis text={node.path} /></dd>
          <dt>unit print</dt><dd className="mono dim"><MidEllipsis text={p?.fingerprint || 'none'} title={`Fingerprint of the source unit the node was extracted from: a run processes a unit again only when it changes\n${p?.fingerprint || 'none'}`} /></dd>
          <dt>node print</dt><dd className="mono dim"><MidEllipsis text={node.fingerprint} title={`Fingerprint of the node as shown here: a promotion sends it, and the server refuses when the node changed since\n${node.fingerprint}`} /></dd>
        </dl>
        {showSrc && (
          <div className="nr-src">
            {src.isLoading && <Loading>Reading the source unit</Loading>}
            {src.isError && <p className="cc-err" role="alert">The source unit could not be read: {errorText(src.error)}</p>}
            {src.data && (
              <>
                <div className="nr-sec-h">
                  <span className="count">{src.data.sourceId}:{src.data.key} · lines {src.data.offset}–{src.data.offset + src.data.count - 1} of {src.data.totalLines}</span>
                  {src.data.hasMore && <button type="button" className="lnk nr-more" onClick={() => setSrcLines((n) => n + SOURCE_STEP)}>{SOURCE_STEP} more lines</button>}
                </div>
                <pre className="well nr-body nr-raw" tabIndex={0} aria-label="Source unit text">{src.data.text}</pre>
              </>
            )}
          </div>
        )}
      </section>

      <section className="nr-sec nr-two" aria-label="Links">
        <LinkList title="Links" arrow="→" items={(node.links ?? []).map((l) => ({ id: l.to, rel: l.rel }))} onOpen={onOpen} canOpen={canOpen} />
        <LinkList title="Backlinks" arrow="←" items={(node.backlinks ?? []).map((b) => ({ id: b.id, rel: b.rel, domain: b.domain, title: b.title }))} hueOf={hueOf} onOpen={onOpen} canOpen={canOpen} />
      </section>

      <section className="nr-sec" aria-label="History">
        <div className="nr-sec-h"><span className="lbl">History</span><span className="count">what the node records</span></div>
        <ol className="nr-hist">
          {history.map((e, i) => (
            <li key={i} data-kind={e.kind}>
              <time className="mono" dateTime={e.at}>{e.at ? fmtDT(e.at) : 'no time'}</time>
              <span className="what">{e.kind === 'promoted' ? <span className="seal seal-sm"><Icon name="check" size={11} /><span className="mono">{e.who}</span></span> : null}{e.text}{e.who && e.kind !== 'promoted' ? <span className="mono hist-by"> · {e.who}</span> : null}</span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
