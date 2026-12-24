import { HardDrive, LogIn, Trash2, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useBackdropClose } from '../hooks/useBackdropClose';
import { useBackStep } from '../hooks/useBackStep';
import { useDialogFocus } from '../hooks/useDialogFocus';

interface DemoAccountDialogProps {
  onClose: () => void;
  /** Leaves the demo for the sign-in screen. */
  onSignIn: () => void;
  /** Opens the window that deletes the chosen demo data. */
  onDeleteAllData: () => void;
}

/** The Account dialog in the demo, where there is no account, token or cloud storage to show. */
export function DemoAccountDialog({ onClose, onSignIn, onDeleteAllData }: DemoAccountDialogProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  useDialogFocus(panelRef);
  const backdrop = useBackdropClose(onClose);
  useBackStep(onClose);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="demo-account-title"
      {...backdrop}
    >
      <div ref={panelRef} className="modal-panel modal-large" tabIndex={-1}>
        <div className="modal-header">
          <div className="header-badges">
            <HardDrive size={20} className="accent-icon" />
            <h2 id="demo-account-title" className="modal-heading">
              You Are Using the Demo
            </h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close demo details">
            <X size={20} />
          </button>
        </div>

        <div className="form-scroll">
          <section className="security-card">
            <h3>No account</h3>
            <p className="muted-copy">
              You are not signed in. Demo recipes, the meal plan and the shopping list are saved only
              in this browser: they are never sent to the recipe service, and other devices cannot
              see them. They stay here after you leave the demo, so on a shared computer delete them
              first.
            </p>
            <p className="muted-copy">
              Sharing a recipe by link needs an account, because the link opens the recipe from the
              recipe service.
            </p>
            <p className="muted-copy">
              A new account starts with a few sample recipes, not your demo recipes. To take your demo
              recipes with you, close this window, press the Export button at the top of the page (on a
              phone, it is under More), then import that file after you sign in.
            </p>
            <div>
              <button type="button" className="btn btn-primary" onClick={onSignIn}>
                <LogIn size={16} />
                Leave Demo and Sign In
              </button>
            </div>
          </section>

          <section className="security-card danger-zone">
            <h3>
              <Trash2 size={16} className="inline-icon" /> Delete My Demo Data
            </h3>
            <p className="muted-copy">
              This demo is saved only in this browser, and anyone who uses this browser shares it. Deleting
              from it changes nothing in any other browser. You choose what goes: the recipes, meal plan,
              shopping list, or all of them. This cannot be undone. &ldquo;Restore sample recipes&rdquo; at the
              top of the page (on a phone, under More) brings back only the original recipes, not ones you added.
            </p>
            <div>
              <button type="button" className="btn btn-danger-outline" onClick={onDeleteAllData}>
                <Trash2 size={16} />
                Delete My Demo Data…
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
