/**
 * Theme — Light, Dark or Auto.
 *  · The choice is the `data-theme` attribute of <html>: 'light' or 'dark'. Auto removes the attribute and the tokens
 *    (styles/tokens.css) follow the operating system through prefers-color-scheme.
 *  · The choice is kept in localStorage: a per-viewer convenience. Where storage is blocked the control still works, it
 *    just does not remember.
 *  · `?theme=light` or `?theme=dark` in the address (the query, before the '#') overrides the stored choice for that page
 *    load and is not stored: a link or a capture can pin a theme without changing what the viewer chose.
 *  index.html applies the same rule before the first paint, with the same key, so the page never flashes the other theme.
 */
import { useSyncExternalStore } from 'react';

export type ThemeChoice = 'light' | 'dark' | 'auto';
export type ResolvedTheme = 'light' | 'dark';
export const THEME_KEY = 'studio.theme';
export const THEME_CHOICES: readonly ThemeChoice[] = ['light', 'dark', 'auto'];

const isFixed = (v: unknown): v is ResolvedTheme => v === 'light' || v === 'dark';

/** The theme a query string pins, or null. Only `light` and `dark` pin; anything else is ignored. */
export function themeFromSearch(search: string): ResolvedTheme | null {
  let v: string | null = null;
  try { v = new URLSearchParams(search).get('theme'); } catch { /* not a query string */ }
  return isFixed(v) ? v : null;
}

/** The choice a page starts with: the address wins over the stored value; nothing valid means Auto. */
export function initialTheme(search: string, stored: string | null): ThemeChoice {
  return themeFromSearch(search) ?? (isFixed(stored) ? stored : 'auto');
}

/** Write the choice onto the root element: an attribute for Light and Dark, no attribute for Auto. */
export function applyTheme(choice: ThemeChoice, root: { setAttribute(n: string, v: string): void; removeAttribute(n: string): void }): void {
  if (choice === 'auto') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', choice);
}

// ── the store behind the control (browser only; in Node the choice stays 'auto' and nothing is touched) ──
const hasDom = typeof document !== 'undefined' && typeof window !== 'undefined';
const readStored = (): string | null => { try { return localStorage.getItem(THEME_KEY); } catch { return null; } };
const systemDark = (): MediaQueryList | null => { try { return hasDom ? window.matchMedia('(prefers-color-scheme: dark)') : null; } catch { return null; } };

let choice: ThemeChoice = hasDom ? initialTheme(window.location.search, readStored()) : 'auto';
let version = 0;
const subs = new Set<() => void>();
const emit = () => { version++; subs.forEach((f) => f()); };
if (hasDom) {
  applyTheme(choice, document.documentElement);
  // Auto follows the system while the page is open
  systemDark()?.addEventListener('change', () => { if (choice === 'auto') emit(); });
}

export function setTheme(next: ThemeChoice): void {
  choice = next;
  if (hasDom) applyTheme(next, document.documentElement);
  try { if (next === 'auto') localStorage.removeItem(THEME_KEY); else localStorage.setItem(THEME_KEY, next); } catch { /* remembering is a convenience */ }
  emit();
}
export const getTheme = (): ThemeChoice => choice;
/** What is on screen now: the choice, or for Auto what the system asks for. */
export const resolvedTheme = (): ResolvedTheme => (choice === 'auto' ? (systemDark()?.matches ? 'dark' : 'light') : choice);

const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
const snapshot = () => version;

/** The current choice, the theme it resolves to, and the setter. Re-renders when either changes. */
export function useTheme(): { choice: ThemeChoice; resolved: ResolvedTheme; setTheme: (c: ThemeChoice) => void } {
  useSyncExternalStore(subscribe, snapshot, snapshot);
  return { choice, resolved: resolvedTheme(), setTheme };
}

/** The computed value of a design token (`--wire`, `--p-2`, …) for what cannot read CSS variables itself: a canvas. Read it
 *  at draw time, or again when useTheme().resolved changes. Empty in Node. */
export function tokenValue(name: string): string {
  if (!hasDom) return '';
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
