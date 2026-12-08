import { useSyncExternalStore } from 'react';

/**
 * The height the Pipeline screen's source table may take on the stage, in px: what is left of the stage (the scrolling `main` of the shell)
 * under the screen header and above the two panels at their least height. Null where the page flows instead of being
 * fitted to the window (the narrow layout), and outside a browser.
 */
const FLOW_BELOW = 900;
const AROUND_TABLE = 22 + 48 + 16 + 248; // the stage's padding, the screen header, two gaps, the panels' least height
function room(): number | null {
  if (typeof document === 'undefined' || window.innerWidth <= FLOW_BELOW) return null;
  const main = document.getElementById('main');
  return main ? main.clientHeight - AROUND_TABLE : null;
}
const onResize = (f: () => void) => { addEventListener('resize', f); return () => removeEventListener('resize', f); };
export function useTableRoom(): number | null {
  return useSyncExternalStore(onResize, room, () => null);
}
