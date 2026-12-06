/**
 * Hash routing — `#/<screen>/<rest…>`. The Shell looks only at screen; screens use rest as a deep link.
 *  rest is decoded here, exactly once: screens receive the plain value and pass the plain value to go().
 *  A hand-written link with a stray '%' is not valid percent-encoding; it is taken literally instead of throwing.
 */
import { useEffect, useState } from 'react';

export interface Route { screen: string; rest: string }

const decode = (s: string): string => { try { return decodeURIComponent(s); } catch { return s; } };

export const parseHashString = (hash: string): Route => {
  const h = hash.replace(/^#\/?/, '');
  const i = h.indexOf('/');
  return i < 0 ? { screen: decode(h), rest: '' } : { screen: decode(h.slice(0, i)), rest: decode(h.slice(i + 1)) };
};

export const parseHash = (): Route => parseHashString(location.hash);

/** The hash go() sets — the inverse of parseHashString for any rest value. */
export const hashFor = (screen: string, rest?: string): string => (rest ? `#/${screen}/${encodeURIComponent(rest)}` : `#/${screen}`);

export function useRoute(): Route {
  const [r, setR] = useState<Route>(parseHash);
  useEffect(() => { const h = () => setR(parseHash()); addEventListener('hashchange', h); return () => removeEventListener('hashchange', h); }, []);
  return r;
}

export const go = (screen: string, rest?: string) => { location.hash = hashFor(screen, rest); };
