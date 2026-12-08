/**
 * The Studio's own icons: drawn for this interface on a 16 px grid, 1.5 px strokes in the current colour (class `ic`).
 * An icon is decoration: it is hidden from assistive technology, and the control it sits in carries the name.
 * (The four icons in ui.tsx — IcPlay, IcRotate, IcEye, IcStop — are a different set, copied from Lucide with its notice.)
 */
const PATHS = {
  pipeline: <><circle cx="3" cy="8" r="1.75" /><circle cx="13" cy="8" r="1.75" /><path d="M5 8h6M9 5.5 11.5 8 9 10.5" /></>,
  graph: <><circle cx="4" cy="4" r="1.75" /><circle cx="12" cy="5.5" r="1.75" /><circle cx="7" cy="12" r="1.75" /><path d="M5.7 4.4 10.3 5.2M4.6 5.7 6.4 10.4M10.9 7 8.1 10.7" /></>,
  nodes: <path d="M3 4h10M3 8h10M3 12h10" />,
  query: <><circle cx="7" cy="7" r="4" /><path d="m10 10 3.5 3.5" /></>,
  agent: <><path d="M11.6 4.3a5 5 0 1 0 0 7.4" /><circle cx="12.2" cy="8" r="1.3" fill="currentColor" stroke="none" /></>,
  dev: <path d="M5.5 5 2.5 8l3 3M10.5 5l3 3-3 3" />,
  check: <path d="m3.5 8.5 3 3 6-7" />,
  cross: <path d="m4 4 8 8M12 4l-8 8" />,
  wait: <path d="M6 4v8M10 4v8" />,
  lock: <><rect x="4" y="7" width="8" height="6" rx="1" /><path d="M5.8 7V5.5a2.2 2.2 0 0 1 4.4 0V7" /></>,
  out: <path d="M5 11 11 5M6 5h5v5" />,
  person: <><circle cx="8" cy="5.5" r="2.5" /><path d="M3 13.5c.6-2.6 2.6-4 5-4s4.4 1.4 5 4" /></>,
  record: <><rect x="3.5" y="2.5" width="9" height="11" rx="1" /><path d="M6 6h4M6 8.5h4M6 11h2" /></>,
  plus: <path d="M8 3.5v9M3.5 8h9" />,
  minus: <path d="M3.5 8h9" />,
  down: <path d="m4 6 4 4 4-4" />,
  right: <path d="m6 4 4 4-4 4" />,
} as const;

export type IconName = keyof typeof PATHS;
export const ICON_NAMES = Object.keys(PATHS) as IconName[];

export function Icon({ name, size = 14 }: { name: IconName; size?: number }) {
  return <svg className="ic" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" focusable="false">{PATHS[name]}</svg>;
}
