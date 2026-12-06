/**
 * Contains a render error to one screen. Without it React unmounts the whole root: every kept-alive screen,
 * its live log and its subscriptions would vanish because of one bad value (a malformed deep link, an odd payload).
 */
import { Component, type ReactNode } from 'react';

interface Props { name: string; children: ReactNode }
interface State { error: Error | null }

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };
  static getDerivedStateFromError(error: unknown): State { return { error: error instanceof Error ? error : new Error(String(error)) }; }
  componentDidCatch(error: unknown) { console.error(`[studio] the ${this.props.name} screen failed to render`, error); }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div role="alert" className="m-auto max-w-[560px] rounded-md border border-red/60 bg-bg1 p-4 text-[12px] space-y-2">
        <div className="text-red font-medium">The {this.props.name} screen failed to render</div>
        <pre className="whitespace-pre-wrap mono text-[11px] text-muted">{error.message}</pre>
        <div className="text-dim">Other screens keep running. Retry renders this screen again; if the address carries a bad link, open the screen from the menu.</div>
        <button type="button" onClick={() => this.setState({ error: null })} className="h-7 px-3 rounded-md border border-line text-ink hover:bg-bg2">Retry</button>
      </div>
    );
  }
}
