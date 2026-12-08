/**
 * The seal: a person decided. A solid orange fill with the word of the decision, who took it and when, wherever those are
 * known: "CONFIRMED · operator · 14:43:07". Nothing else on a screen is a solid orange fill but the button that takes the
 * decision and the count of what waits for one.
 *   at       an ISO timestamp; shown as a time of day (`time`, the default) or as a date and time (`datetime`)
 *   atTitle  whose clock it is, when that is not the server's: the Agent's seal carries the time this browser sent the
 *            confirmation, and says so
 */
import { Icon } from './Icon';
import { fmtDT, fmtTime } from './ui';

export function Seal({ word, who, at, format = 'time', atTitle, small }: {
  word: string; who?: string | null; at?: string | null; format?: 'time' | 'datetime'; atTitle?: string; small?: boolean;
}) {
  const when = at ? (format === 'datetime' ? fmtDT(at) : fmtTime(at)) : '';
  return (
    <span className={small ? 'seal seal-sm' : 'seal'}>
      <Icon name="check" size={small ? 11 : 13} />{word}
      {who ? <><span className="seal-sep" aria-hidden="true">·</span><span className="mono">{who}</span></> : null}
      {when ? <><span className="seal-sep" aria-hidden="true">·</span><time className="mono" dateTime={at ?? undefined} title={atTitle}>{when}</time></> : null}
    </span>
  );
}
