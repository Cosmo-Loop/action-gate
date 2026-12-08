/** True while the viewport is at most 900 px wide: the width under which the shell unfolds the rail into the page and a
 *  screen stacks its list and its detail (styles/shell.css, styles/screens.css). Rows of a windowed list are taller there. */
import { useEffect, useState } from 'react';

export const NARROW_QUERY = '(max-width: 900px)';

export function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => typeof matchMedia === 'function' && matchMedia(NARROW_QUERY).matches);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const m = matchMedia(NARROW_QUERY);
    const on = () => setNarrow(m.matches);
    on();
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return narrow;
}
