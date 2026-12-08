/**
 * A long id or a long title on one line, cut where it tells least (lib/text.ts).
 *   kind="id"     the middle gives way: the head shrinks behind an ellipsis, the last characters always stay
 *   kind="title"  "A › B › C" keeps its last part: the path before it shrinks first, the last part only when it is alone
 * The cut follows the width the layout leaves (styles/components.css, `.mid`), so nothing is cut that would fit. The whole
 * text is the title attribute, and it is what a screen reader reads and what a selection copies.
 * The element is an inline flex box: give it a place that can shrink (`min-width: 0` in a flex or grid cell).
 */
import { splitMiddle, splitTitle } from '../lib/text';

export function MidEllipsis({ text, kind = 'id', className, title }: {
  text: string; kind?: 'id' | 'title'; className?: string; /** the title attribute, when it should say more than the text itself */ title?: string;
}) {
  const { head, tail } = kind === 'title' ? splitTitle(text) : splitMiddle(text);
  return (
    <span className={`mid${kind === 'title' ? ' mid-title' : ''}${className ? ` ${className}` : ''}`} title={title ?? text}>
      <span className="mid-h">{head}</span>{tail ? <span className="mid-t">{tail}</span> : null}
    </span>
  );
}
