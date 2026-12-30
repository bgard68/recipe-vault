import { Link2Off } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useStopAllSharing } from '../hooks/useStopAllSharing';
import '../share.css';
import '../stopSharing.css';
import { isFocusLost } from '../utils/focus';

interface StopAllSharingProps {
  /**
   * True while the request runs. The window must stay open meanwhile: closed, it could not say that
   * some links still work.
   */
  onBusyChange: (busy: boolean) => void;
}

/** The account window's card that stops every link the user has shared, after asking once. */
export function StopAllSharing({ onBusyChange }: StopAllSharingProps) {
  const { stopping, problem, clearProblem, stopAll } = useStopAllSharing();
  const [asking, setAsking] = useState(false);
  const [done, setDone] = useState(false);
  const openRef = useRef<HTMLButtonElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const questionRef = useRef<HTMLDivElement>(null);
  const wasAsking = useRef(false);

  // Before the browser can take another click or Escape, which would close the window.
  useLayoutEffect(() => {
    onBusyChange(stopping);
  }, [stopping, onBusyChange]);

  // The button just pressed is gone: the safe answer has focus in the question, and the button that
  // asked it has focus again afterwards.
  useEffect(() => {
    if (asking) keepRef.current?.focus();
    else if (wasAsking.current) openRef.current?.focus();
    wasAsking.current = asking;
  }, [asking]);

  // Both buttons are disabled while the request runs, so the question keeps the focus; after a
  // failure the button that tries again has it. A user who moved the focus is left alone.
  useEffect(() => {
    if (!asking) return;
    if (stopping && isFocusLost()) questionRef.current?.focus();
    if (problem && document.activeElement === questionRef.current) confirmRef.current?.focus();
  }, [asking, stopping, problem]);

  const ask = () => {
    setDone(false);
    setAsking(true);
  };

  const keep = () => {
    clearProblem();
    setAsking(false);
  };

  const confirm = async () => {
    if (!(await stopAll())) return;
    setDone(true);
    setAsking(false);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    // Answers the question only: the account window listens on the document for the same key.
    e.stopPropagation();
    if (!stopping) keep();
  };

  let status = '';
  if (stopping) status = 'Stopping all sharing…';
  else if (done) status = 'All sharing is stopped. Links you made before no longer work.';

  return (
    <section className="security-card danger-zone">
      <h3>
        <Link2Off size={16} className="inline-icon" aria-hidden="true" /> Shared Links
      </h3>
      <p className="muted-copy">Stop every recipe link you have shared, all at once.</p>

      {asking ? (
        <div
          ref={questionRef}
          className="stop-sharing-question"
          role="group"
          aria-labelledby="stop-sharing-title"
          aria-describedby="stop-sharing-facts"
          tabIndex={-1}
          onKeyDown={onKeyDown}
        >
          <p id="stop-sharing-title" className="share-strong">
            Stop sharing all your recipes?
          </p>
          <p id="stop-sharing-facts" className="stop-sharing-facts">
            Every link you have shared stops working for everyone who has it. This cannot be undone,
            but you can make new links later.
          </p>
          {problem && (
            <div className="form-error" role="alert">
              {problem}
            </div>
          )}
          <div className="share-actions">
            <button ref={keepRef} type="button" className="btn btn-secondary" onClick={keep} disabled={stopping}>
              Cancel
            </button>
            <button
              ref={confirmRef}
              type="button"
              className="btn btn-danger-outline"
              onClick={() => void confirm()}
              disabled={stopping}
            >
              {problem ? 'Try Again' : 'Stop All Links'}
            </button>
          </div>
        </div>
      ) : (
        <div>
          <button ref={openRef} type="button" className="btn btn-danger-outline" onClick={ask}>
            <Link2Off size={16} aria-hidden="true" />
            Stop All Sharing…
          </button>
        </div>
      )}

      {/* Always in the page, or a screen reader may miss its text. */}
      <p className="stop-sharing-status" role="status">
        {status}
      </p>
    </section>
  );
}
