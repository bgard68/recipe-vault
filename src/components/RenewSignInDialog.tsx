import { LogIn } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useBackStep } from '../hooks/useBackStep';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { useRenewSignIn } from '../hooks/useRenewSignIn';
import { useStarterFocus } from '../hooks/useStarterFocus';
import '../signIn.css';

/**
 * The way out while anything in the app waits for the Microsoft window that renews the sign-in. Shown
 * over whatever is open, once, for every kind of request.
 */
export function RenewSignInDialog() {
  const { stalled, restarting, openAgain, goBack } = useRenewSignIn();
  const open = stalled || restarting;
  const focusStarter = useStarterFocus(open);
  if (!open) return null;
  const onGoBack = () => {
    focusStarter();
    goBack();
  };
  return <RenewSignInPanel restarting={restarting} onOpenAgain={openAgain} onGoBack={onGoBack} />;
}

interface RenewSignInPanelProps {
  /** A new window was just asked for, so another press must not open one more. */
  restarting: boolean;
  onOpenAgain: () => void;
  onGoBack: () => void;
}

function RenewSignInPanel({ restarting, onOpenAgain, onGoBack }: RenewSignInPanelProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  useDialogFocus(panelRef);
  useBackStep(onGoBack);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Captured, so that this Escape does not also close the window underneath.
      e.stopPropagation();
      onGoBack();
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [onGoBack]);

  return (
    <div
      className="modal-backdrop"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="renew-sign-in-title"
      aria-describedby="renew-sign-in-status renew-sign-in-note"
    >
      <div ref={panelRef} className="modal-panel modal-small" tabIndex={-1}>
        <div className="modal-header">
          <div className="header-badges">
            <LogIn size={20} className="accent-icon" aria-hidden="true" />
            <h2 id="renew-sign-in-title" className="modal-heading">
              Renew your sign-in
            </h2>
          </div>
        </div>

        <div className="form-scroll">
          <p id="renew-sign-in-status" className="muted-copy" role="status">
            {restarting
              ? 'Opening a new Microsoft window. Use that one, and close the earlier one if it is still open.'
              : 'Sign in again in the Microsoft window or tab to go on. If you closed it or cannot find it, open it again.'}
          </p>
          <p id="renew-sign-in-note" className="muted-copy">
            If you go back instead, what you typed stays as it is.
          </p>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-secondary" onClick={onGoBack}>
            Go back
          </button>
          {/* Not disabled, which would drop the focus. */}
          <button type="button" className="btn btn-primary" aria-disabled={restarting} onClick={onOpenAgain}>
            Open the window again
          </button>
        </div>
      </div>
    </div>
  );
}
