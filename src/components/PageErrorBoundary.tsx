import { Component, type ReactNode } from 'react';
import { reportError } from '../utils/errors';

/** The whole page when it could not be downloaded or shown. */
export function PageFailed({ message }: { message: string }) {
  return (
    <div className="auth-page">
      <div className="empty-state" role="alert">
        <p>{message}</p>
        <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    </div>
  );
}

interface Props {
  children: ReactNode;
}

interface State {
  failed: boolean;
}

/**
 * Shows PageFailed when the page throws while rendering; without a boundary React removes the whole
 * page and leaves it blank. A class, because React has no hook for this.
 */
export class PageErrorBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(err: unknown) {
    reportError('Show the page', err);
  }

  /** Another page, such as the one of another share link, gets a try of its own. */
  componentDidUpdate(before: Props, stateBefore: State) {
    // stateBefore: a new page that has just failed must not be tried again and again.
    if (stateBefore.failed && this.state.failed && before.children !== this.props.children) {
      this.setState({ failed: false });
    }
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return <PageFailed message="Something went wrong and this page could not be shown. Reload it to carry on." />;
  }
}
