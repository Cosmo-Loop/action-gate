/**
 * A step a person confirms in the page: the statement of what will happen, then the button that sends it. The first button
 * (on a source row, in the screen's header, on the candidates) only opens this; nothing is sent before the Confirm button
 * here, and Cancel closes the step. It is framed as every decision of a person is; a destructive step has a red outline on
 * its button, never a fill. It draws one state and holds none, so the two steps are tested by clicking them.
 */
import type { ReactNode, Ref } from 'react';
import type { Ask } from '../../lib/pipeline';
import { Button } from '../Button';

export function AskStep({ ask, busy, onConfirm, onCancel, children, stepRef }: {
  ask: Ask; /** the request is in flight */ busy?: boolean; onConfirm: () => void; onCancel: () => void; /** what the step names: the ids it will send */ children?: ReactNode;
  stepRef?: Ref<HTMLDivElement>;
}) {
  return (
    <div className={ask.danger ? 'pl-ask is-stop' : 'pl-ask'} role="group" aria-label={ask.title} tabIndex={-1} ref={stepRef} data-ask>
      <p className="pl-ask-t"><b>{ask.title}.</b> {ask.text}</p>
      {children}
      <div className="pl-ask-a">
        <Button size="sm" variant={ask.danger ? 'danger' : 'decide'} loading={busy} onClick={onConfirm}>{ask.confirm}</Button>
        <Button size="sm" disabled={busy} onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}
