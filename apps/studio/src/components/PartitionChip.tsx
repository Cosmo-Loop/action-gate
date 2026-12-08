/**
 * PartitionChip — a square of the partition's hue and its name, optionally its node count.
 * With `onToggle` it is a toggle button (`pressed` = the partition is in scope; off is hollow and dashed); without, a label.
 * The hue comes from the partition's place in the server's order: pass `hue` from usePartitionHues() (lib/partitions.ts).
 */
export function PartitionChip({ id, hue, count, pressed, onToggle, title, size = 'md' }: {
  id: string; hue: string; count?: number; pressed?: boolean; onToggle?: () => void; title?: string; size?: 'sm' | 'md';
}) {
  const body = <><span className="sw" style={{ background: hue }} />{id}{count !== undefined && <span className="n">{count}</span>}</>;
  const cls = size === 'sm' ? 'pt pt-sm' : 'pt';
  return onToggle
    ? <button type="button" className={cls} aria-pressed={pressed ?? true} onClick={onToggle} title={title}>{body}</button>
    : <span className={cls} title={title}>{body}</span>;
}
