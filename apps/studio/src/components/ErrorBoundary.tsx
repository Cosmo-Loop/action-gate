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
      <div role="alert" className="panel m-auto max-w-[560px]">
        <header className="panel-h"><span className="dotst err" aria-hidden="true" /><h2>The {this.props.name} screen failed to render</h2></header>
        <div className="panel-b pad flex flex-col gap-2 items-start">
          <pre className="well w-full whitespace-pre-wrap text-refuse-text">{error.message}</pre>
          <p className="text-[12px] text-text-2">Other screens keep running. Retry renders this screen again; if the address carries a bad link, open the screen from the menu.</p>
          <button type="button" onClick={() => this.setState({ error: null })} className="btn btn-secondary btn-sm">Retry</button>
        </div>
      </div>
    );
  }
}
