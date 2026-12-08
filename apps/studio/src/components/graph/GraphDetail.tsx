/**
 * The Graph screen's side panel: the selected node, read with the same reader as on the Nodes and Query screens
 * (components/NodeReader.tsx): the same fields in the same order, the same link lists, the same empty state.
 *  · The node is read from GET /api/kb/nodes/<id>. A linked node that is in the picture selects that node; one that is not
 *    (its partition is switched off) is listed without being a button.
 *  · Promotion and withdrawal stay on the Nodes screen: the panel's header leads there ("Review in Nodes" when the node
 *    waits for a person), and a note says where the node stands.
 * With nothing selected the panel offers ways in: the nodes that wait for a person, and the most linked ones.
 */
import { memo, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { errorText } from '../../lib/errors';
import { F_AGAIN, F_WAIT, HUB_DEGREE, type GraphModel } from '../../lib/graph';
import { WAIT_LABEL } from '../../lib/review';
import { Button } from '../Button';
import { GradeGlyph } from '../Grade';
import { Icon } from '../Icon';
import { MidEllipsis } from '../MidEllipsis';
import { NodeReader, ReaderLinks, StandingNote } from '../NodeReader';
import { Panel } from '../Panel';
import { Empty, Loading } from '../States';
import { WaitGlyph } from './GraphLegend';

function Way({ g, i, end, onSelect }: { g: GraphModel; i: number; end: string; onSelect: (id: string) => void }) {
  const n = g.nodes[i]; const wait = (g.flags[i] & F_WAIT) !== 0;
  return (
    <button type="button" onClick={() => onSelect(n.id)} aria-label={`${n.id}, ${n.grade}, ${end}`}>
      <span aria-hidden="true">{wait ? <WaitGlyph kind={(g.flags[i] & F_AGAIN) ? 'reverify' : 'pending'} size={12} /> : <GradeGlyph grade={n.grade} />}</span>
      <MidEllipsis className="id" text={n.id} title={`${n.id}\n${n.title}`} />
      <span className="rel">{end}</span>
    </button>
  );
}

/** Ways into the graph while nothing is selected: what waits for a person first, then the most linked nodes. */
function Ways({ g, onSelect }: { g: GraphModel; onSelect: (id: string) => void }) {
  const { waits, hubs } = useMemo(() => {
    const all = Array.from({ length: g.n }, (_, i) => i);
    return {
      // verify again before pending review: there are few of the first, and each was a fact until its source changed
      waits: all.filter((i) => g.flags[i] & F_WAIT).sort((a, b) => (g.flags[b] & F_AGAIN) - (g.flags[a] & F_AGAIN) || a - b).slice(0, 8),
      hubs: all.filter((i) => g.deg[i] >= HUB_DEGREE).sort((a, b) => g.deg[b] - g.deg[a] || a - b).slice(0, 10),
    };
  }, [g]);
  if (!waits.length && !hubs.length) return null;
  return (
    <div className="gd-ways">
      {waits.length > 0 && (
        <div>
          <span className="lbl">Waits for a person</span>
          <div className="gd-links">{waits.map((i) => <Way key={i} g={g} i={i} end={WAIT_LABEL[(g.flags[i] & F_AGAIN) ? 'reverify' : 'pending']} onSelect={onSelect} />)}</div>
          {g.waits > waits.length && <p className="gd-more">and {(g.waits - waits.length).toLocaleString('en-US')} more</p>}
        </div>
      )}
      {hubs.length > 0 && (
        <div>
          <span className="lbl">Most linked</span>
          <div className="gd-links">{hubs.map((i) => <Way key={i} g={g} i={i} end={`${g.deg[i]} ${g.deg[i] === 1 ? 'link' : 'links'}`} onSelect={onSelect} />)}</div>
        </div>
      )}
    </div>
  );
}

export const GraphDetail = memo(function GraphDetail({ g, sel, hue, onSelect, onClear }: {
  g: GraphModel | null; /** index of the selected node, -1 for none */ sel: number; hue: (id: string) => string; onSelect: (id: string) => void; onClear: () => void;
}) {
  const id = g && sel >= 0 && sel < g.n ? g.nodes[sel].id : null;
  const detail = useQuery({ queryKey: ['node', id], queryFn: () => api.node(id!), enabled: !!id, retry: false });
  const d = detail.data && detail.data.id === id ? detail.data : null;
  return (
    <Panel pad={false} className="g-detail" label="Selected node" title={id ? <MidEllipsis className="mono nd-id" text={id} /> : 'Node'}
      right={id ? <>{d ? <ReaderLinks node={d} nodes /> : null}<button type="button" className="gd-x" onClick={onClear} aria-label="Clear the selection" title="Clear the selection (Esc)"><Icon name="cross" size={12} /></button></> : undefined}>
      {!g || !g.n ? <Empty title="No node is open">There is no node in the picture yet.</Empty>
        : !id ? <Empty title="No node is open" action={<Ways g={g} onSelect={onSelect} />}>Pick a node in the picture to read it: its text, its source and its links.</Empty>
        : !d ? (detail.isError ? <Empty title="This node could not be opened" action={<Button onClick={() => detail.refetch()}>Try again</Button>}><span className="mono">{id}</span>: {errorText(detail.error)}</Empty> : <Loading>Loading {id}</Loading>)
        : (
          <div className="nd"><div className="nd-read" key={d.id}>
            <NodeReader node={d} hue={hue(d.domain)} hueOf={hue} onOpen={onSelect} canOpen={(x) => g.index.has(x)}><StandingNote node={d} /></NodeReader>
          </div></div>
        )}
    </Panel>
  );
});
