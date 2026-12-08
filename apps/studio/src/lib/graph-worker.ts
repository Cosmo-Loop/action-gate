/**
 * The Graph screen's layout, off the page's thread (lib/graph-layout.ts does the work).
 *   in   { type: 'start', run, input, dims, animate }   begin a run; an earlier one is dropped
 *        { type: 'stop' }                               drop the run in flight
 *   out  { type: 'frame', run, frame }                  positions as the run goes (transferred), and the final ones with done = true
 */
import { driveLayout, type Dim, type LayoutInput } from './graph-layout';

interface Scope { onmessage: ((e: MessageEvent) => void) | null; postMessage(message: unknown, transfer: Transferable[]): void }
const scope = self as unknown as Scope;

let current = 0;
scope.onmessage = (e: MessageEvent) => {
  const msg = e.data as { type: 'start'; run: number; input: LayoutInput; dims: Dim[]; animate: boolean } | { type: 'stop' };
  if (msg.type === 'stop') { current = 0; return; }
  const run = current = msg.run;
  driveLayout(msg.input, msg.dims, msg.animate, (frame) => scope.postMessage({ type: 'frame', run, frame }, [frame.pos.buffer]), () => current === run);
};
