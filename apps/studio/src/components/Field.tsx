/**
 * Form controls. Borders hold 3:1 against every surface they sit on; an invalid field is framed in red and says why
 * beside it (FieldMessage).
 *   Input     a single line. `onChange` receives the value.
 *   Textarea  several lines; grows with its content where the browser can.
 *   Select    a native select; pass `options`, or `children` for option groups.
 *   Checkbox  a labelled check.
 */
import type { InputHTMLAttributes, KeyboardEvent, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react';

type Size = 'sm' | 'md';
const cls = (size: Size | undefined, mono: boolean | undefined, extra: string) => ['inp', size === 'sm' ? 'inp-sm' : '', mono ? 'mono' : '', extra].filter(Boolean).join(' ');

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value' | 'size' | 'className'> {
  value: string; onChange: (v: string) => void; size?: Size; mono?: boolean; invalid?: boolean; className?: string;
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
}
export function Input({ value, onChange, size = 'sm', mono, invalid, className = '', ...rest }: InputProps) {
  return <input value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={invalid || undefined} className={cls(size, mono, className)} {...rest} />;
}

export interface TextareaProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'onChange' | 'value' | 'className'> {
  value: string; onChange: (v: string) => void; mono?: boolean; invalid?: boolean; className?: string;
}
export function Textarea({ value, onChange, mono, invalid, className = '', rows = 2, ...rest }: TextareaProps) {
  return <textarea value={value} rows={rows} onChange={(e) => onChange(e.target.value)} aria-invalid={invalid || undefined} className={cls('md', mono, className)} {...rest} />;
}

export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, 'onChange' | 'value' | 'size' | 'className'> {
  value: string; onChange: (v: string) => void; options?: { value: string; label: string }[]; size?: Size; className?: string; children?: ReactNode;
}
export function Select({ value, onChange, options, size = 'sm', className = '', children, ...rest }: SelectProps) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={cls(size, false, className)} {...rest}>
      {options ? options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>) : children}
    </select>
  );
}

export function Checkbox({ checked, onChange, disabled, title, children }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; title?: string; children: ReactNode }) {
  return <label className="chk" title={title}><input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />{children}</label>;
}

export function FieldMessage({ children }: { children: ReactNode }) {
  return <p className="field-msg" role="alert">{children}</p>;
}
