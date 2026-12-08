/**
 * The way to another screen: one component, one wording.
 *   "Open in Nodes"    read the node where it can be reviewed
 *   "Open in Graph"    see the node among its links
 *   "Review in Nodes"  only for a node that waits for a person (pending review, or verify again): it is framed in orange,
 *                      like everything that waits for one
 * It is a link, not a button: it changes the address (`#/nodes/<id>`), so it can be opened in a new tab and followed back.
 */
import { hashFor } from '../lib/route';
import { Icon } from './Icon';

export type LinkedScreen = 'nodes' | 'graph';
const SCREEN_NAME: Record<LinkedScreen, string> = { nodes: 'Nodes', graph: 'Graph' };

/** The words of the link. `review` is honoured for Nodes only: nothing is reviewed on the Graph screen. */
export const screenLinkLabel = (to: LinkedScreen, review = false): string => (review && to === 'nodes' ? 'Review in Nodes' : `Open in ${SCREEN_NAME[to]}`);

export function ScreenLink({ to, id, review = false, size = 'sm', quiet = false }: {
  to: LinkedScreen;
  /** the node to open there */
  id?: string;
  /** the node waits for a person: "Review in Nodes", framed in orange */
  review?: boolean;
  size?: 'sm' | 'md';
  /** no frame: for a panel header, beside other tools */
  quiet?: boolean;
}) {
  const label = screenLinkLabel(to, review);
  const variant = review && to === 'nodes' ? 'btn-review' : quiet ? 'btn-ghost' : 'btn-secondary';
  return (
    <a className={`btn ${variant}${size === 'sm' ? ' btn-sm' : ''}`} href={hashFor(to, id)} title={id ? `${label}: ${id}` : label}>
      {label}<Icon name="out" size={12} />
    </a>
  );
}
