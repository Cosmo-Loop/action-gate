/**
 * Inheriting verification is given node by node, after the node's whole body was shown. The candidate list carries an excerpt
 * only, so a candidate cannot be ticked from the list: the person opens it (its body is fetched and shown in full) and only then
 * can tick it, and only while the opened node is still the one listed. The fingerprint sent is the one of the body that was shown.
 */
import type { InheritCandidate, NodeDetail } from './api';

/** What was shown of each opened candidate: the id and the fingerprint of the body on screen */
export type Opened = ReadonlyMap<string, Pick<NodeDetail, 'id' | 'fingerprint'>>;

/** `unopened`: its body has not been shown, so it cannot be ticked. `changed`: the body shown is not the one listed (the node
 *  moved on between the list and the opening), so it cannot be ticked until the list is reloaded. `ready`: it can be ticked. */
export type TickState = 'unopened' | 'changed' | 'ready';

export function tickState(c: Pick<InheritCandidate, 'id' | 'fingerprint'>, opened: Opened): TickState {
  const o = opened.get(c.id);
  if (!o || o.id !== c.id) return 'unopened';
  return o.fingerprint === c.fingerprint ? 'ready' : 'changed';
}

/** The items to send: the ticked candidates whose body was shown and is still the one listed, each with the fingerprint shown.
 *  A tick on anything else is dropped here, whatever put it there. */
export function inheritItems(ticked: Iterable<Pick<InheritCandidate, 'id' | 'fingerprint'>>, opened: Opened): { id: string; fingerprint: string }[] {
  const out: { id: string; fingerprint: string }[] = [];
  for (const c of ticked) if (tickState(c, opened) === 'ready') out.push({ id: c.id, fingerprint: opened.get(c.id)!.fingerprint });
  return out;
}
