/** The Light / Dark / Auto control of the shell. The rule it follows is in lib/theme.ts. */
import { THEME_CHOICES, useTheme } from '../lib/theme';

export function ThemeControl() {
  const { choice, setTheme } = useTheme();
  return (
    <div className="seg" role="group" aria-label="Theme">
      {THEME_CHOICES.map((c) => (
        <button key={c} type="button" aria-pressed={choice === c} onClick={() => setTheme(c)} title={c === 'auto' ? 'Follow the operating system' : undefined}>{c}</button>
      ))}
    </div>
  );
}
