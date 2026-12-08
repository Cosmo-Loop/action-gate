/**
 * The confirmation card: where a command stops and waits for a person. A white reading surface; an orange frame while it
 * waits, a neutral frame and an orange seal once a person decided.
 *
 * The card is the confirmation: one click on [Confirm and run] runs the command, and nothing asks a second time.
 * What the card shows is what will be sent: `inputText` is the JSON text of the input, the fields above it are read from
 * that same text, whole (a long value scrolls inside its field, it is never cut), and editing it (the Edit switch) changes
 * both. A text that is not a JSON object cannot be confirmed.
 *
 * States:
 *   pending    it waits: Confirm and run and, when `onDismiss` is given, Dismiss
 *   running    the execution is in flight: no second click
 *   confirmed  a person confirmed and it ran: the seal (who, and when this browser sent it), and the input as it ran
 *   failed     a person confirmed and the execution failed: red frame, the failure with its code (`error`)
 *   dismissed  a person declined: neutral, nothing ran (`onRestore` brings the card back)
 * When the state changes the card keeps the focus (useCardFocus): the button that was pressed is gone or disabled by then.
 */
import { useState, type ReactNode } from 'react';
import { Button } from './Button';
import { KindTag } from './Tag';
import { GuardNotice } from './GuardNotice';
import { Seal } from './Seal';
import { inputValue } from '../lib/observation';
import { useEntrance } from './useEntrance';
import { useCardFocus } from './useCardFocus';

export type CardState = 'pending' | 'running' | 'confirmed' | 'failed' | 'dismissed';
export const CARD_STATUS: Record<CardState, string> = {
  pending: 'Waits for a person', running: 'Executing', confirmed: 'Confirmed by a person', failed: 'Execution failed', dismissed: 'Dismissed · nothing ran',
};
export const CONFIRM_LABEL = 'Confirm and run';
/** A value longer than this is drawn in a region of its own that scrolls. */
const SCROLL_FROM = 300;

export interface ConfirmCardProps {
  state: CardState;
  /** The action's name, as the catalogue has it */
  name: string;
  kind?: string;
  /** What the action does, from its catalogue entry */
  desc?: string;
  /** The gate's guard verdict on the input, when it raised one */
  guard?: { level: string; reasons: string[] } | null;
  /** The input as JSON text: for a waiting card the text that will be sent, otherwise the input that ran */
  inputText: string;
  /** Present on a waiting card: the person may edit the input before confirming */
  onInputText?: (v: string) => void;
  /** The input is no longer the one the model proposed: a person changed it on this card */
  edited?: boolean;
  /** The input field that carries the scope value the gate checked (a changed value is checked again on execution) */
  scopeField?: string;
  /** Labelled facts under the input: what the gate checked, what preceded the proposal */
  facts?: { label: string; text: ReactNode }[];
  /** The server's small print about the proposal: the description of the confirming button (its title) */
  note?: string;
  /** Why the card cannot proceed or what went wrong: an input that is not JSON, a failed request, a failed execution */
  error?: string;
  /** Who decided, for the seal */
  who?: string;
  /** When this browser sent the confirmation (ISO), for the seal */
  at?: string;
  /** Another operation of the conversation is in flight: confirming must wait */
  busy?: boolean;
  onConfirm?: () => void;
  onDismiss?: () => void;
  onRestore?: () => void;
  /** Shown once the execution is recorded: feeds the result back to the model again if the turn stopped */
  onContinue?: () => void;
  /** The card appears because the turn just stopped at it (an event of the product): it rises into place and its ring
   *  pulses, once. A card that is drawn settled, or brought back by a person, does neither */
  enter?: boolean;
  cardRef?: (el: HTMLElement | null) => void;
}

function parseObject(text: string): Record<string, unknown> | null {
  try { const v: unknown = JSON.parse(text); return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null; } catch { return null; }
}

export function ConfirmCard({ state, name, kind = 'command', desc, guard, inputText, onInputText, edited, scopeField, facts = [], note, error, who, at, busy, onConfirm, onDismiss, onRestore, onContinue, enter, cardRef }: ConfirmCardProps) {
  const input = parseObject(inputText);
  const waiting = state === 'pending';
  const editable = waiting && !!onInputText;
  const [editing, setEditing] = useState(false);
  const entering = useEntrance(!!enter);
  const pulsing = useEntrance(!!enter, 1900);
  const own = useCardFocus<HTMLElement>(state);
  const showEditor = editable && (editing || !input);
  const entries = input ? Object.entries(input) : [];
  const what = waiting ? 'What will run' : state === 'running' ? 'What is running' : state === 'dismissed' ? (edited ? 'What would have run' : 'What was proposed') : 'What ran';
  const how = waiting ? (edited ? ', edited on this card' : editable ? ', editable' : '') : edited ? ', as edited on this card' : '';
  return (
    <article className={`cc${entering ? ' enter' : ''}${pulsing ? ' pulse' : ''}`} data-state={state} tabIndex={-1} ref={(el) => { own.current = el; cardRef?.(el); }} aria-label={`Confirmation card, ${name}: ${CARD_STATUS[state]}`}>
      <header className="cc-h">
        <span className="cc-st">{state === 'running' ? <span className="spin" aria-hidden="true" /> : <i className="cc-ring" />}{CARD_STATUS[state]}</span>
        <span className="cc-what"><span className="act">{name}</span><KindTag kind={kind} /></span>
      </header>
      <div className="cc-b">
        {desc ? <p className="cc-d" data-pending-fact>{desc}</p> : null}
        <GuardNotice guard={guard} />
        <div className="cc-in">
          <div className="cc-in-h">
            <span className="lbl">{what} <em>· input{how}</em></span>
            {editable && input && <Button variant="ghost" size="sm" pressed={editing} onClick={() => setEditing((v) => !v)}>Edit</Button>}
          </div>
          {input ? (
            entries.length ? (
              <dl className="cc-f">
                {entries.map(([k, v]) => { const val = inputValue(v, Infinity); const scroll = val.full.length > SCROLL_FROM; return (
                  <div key={k} className="contents">
                    <dt>{k}</dt>
                    {/* the whole value, always: a long one scrolls inside its field and can be reached with the keyboard */}
                    <dd className={scroll ? 'long scroll' : val.full.length > 48 ? 'long' : undefined} tabIndex={scroll ? 0 : undefined}>
                      {val.full}{scopeField === k && <span className="scope" title="The gate checked the permission on this value; a changed value is checked again on execution">scope</span>}
                    </dd>
                  </div>
                ); })}
              </dl>
            ) : <p className="cc-d">no input</p>
          ) : <p className="cc-err" role="alert">The input is not a JSON object: nothing can be sent until it is.</p>}
          {showEditor && (
            <textarea className="inp mono" aria-label={`Input of ${name}, JSON`} aria-invalid={!input || undefined} spellCheck={false}
              rows={Math.min(12, Math.max(2, inputText.split('\n').length))} value={inputText} onChange={(e) => onInputText!(e.target.value)} />
          )}
        </div>
        {facts.length ? <dl className="cc-m">{facts.map((f) => <div key={f.label} className="contents" data-pending-fact><dt>{f.label}</dt><dd>{f.text}</dd></div>)}</dl> : null}
        {error ? <p className="cc-err" role="alert">{error}</p> : null}
      </div>
      <footer className="cc-foot">
        <div className="cc-act">
          {(state === 'pending' || state === 'running') && <>
            <Button variant="decide" disabled={state === 'running' || busy || !input} onClick={onConfirm} title={note}>{CONFIRM_LABEL}</Button>
            {onDismiss && <Button disabled={state === 'running'} onClick={onDismiss} title="Turns the proposal down in this browser: nothing is sent, and Undo brings the card back">Dismiss</Button>}
          </>}
          {(state === 'confirmed' || state === 'failed') && <Seal word="Confirmed" who={who} at={at} atTitle="when this browser sent it" />}
          {(state === 'confirmed' || state === 'failed') && onContinue && (
            <Button disabled={busy} onClick={onContinue} title="The turn continues by itself after an execution. Use this only if it stopped: it feeds the result back to the model again">Continue</Button>
          )}
          {state === 'dismissed' && <>
            <Button variant="decide" disabled>{CONFIRM_LABEL}</Button>
            <Button disabled>Dismissed</Button>
            {onRestore && <Button variant="ghost" onClick={onRestore} title="Bring the card back: the proposal can still be confirmed">Undo</Button>}
          </>}
        </div>
      </footer>
    </article>
  );
}
