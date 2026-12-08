/**
 * An entrance plays once. `active` at mount means "this element arrived with an event" (a streamed step, a card the turn
 * just stopped at); the returned flag is true for the length of the entrance and then false for good, so that nothing
 * replays it later: not a screen coming back from `hidden`, not a container query folding the lanes.
 */
import { useEffect, useState } from 'react';

export function useEntrance(active: boolean, ms = 640): boolean {
  const [on, setOn] = useState(active);
  useEffect(() => {
    if (!on) return;
    const id = setTimeout(() => setOn(false), ms);
    return () => clearTimeout(id);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return on;
}
