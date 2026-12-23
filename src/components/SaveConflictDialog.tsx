import { AlertTriangle } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useBackStep } from '../hooks/useBackStep';
import { useDialogFocus } from '../hooks/useDialogFocus';

interface SaveConflictDialogProps {
  /** The recipe's title, as the user opened it. Rendered as text, never as markup. */
  recipeTitle: string;
  /** True while a choice is being carried out; both choices are disabled meanwhile. */
  busy: boolean;
  onLoadTheirs: () => void;
  onKeepMine: () => void;
  /** Escape: back to the form with the edits, nothing saved or discarded. */
  onDismiss: () => void;
}

/**
 * Shown over the recipe form when saving was refused because the recipe was changed elsewhere
 * (another tab or device) since the form was opened. The user picks whose version wins.
 */
export function SaveConflictDialog({
  recipeTitle,
  busy,
  onLoadTheirs,
  onKeepMine,
  onDismiss,
}: SaveConflictDialogProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  useDialogFocus(panelRef);
  useBackStep(() => {
    if (busy) return false;
    onDismiss();
  });

  useEffect(() => {
    // On document, not window, so stopPropagation keeps this Escape from also reaching the
    // recipe form's window listener underneath, which would close the form.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (!busy) onDismiss();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [busy, onDismiss]);

  return (
    <div
      className="modal-backdrop"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="save-conflict-title"
      aria-describedby="save-conflict-description"
    >
      <div ref={panelRef} className="modal-panel modal-small" tabIndex={-1}>
        <div className="modal-header">
          <div className="header-badges">
            <AlertTriangle size={20} className="accent-icon" />
            <h2 id="save-conflict-title" className="modal-heading">
              Changed elsewhere
            </h2>
          </div>
        </div>

        <div className="form-scroll">
          <p id="save-conflict-description" className="muted-copy">
            &ldquo;{recipeTitle}&rdquo; was changed somewhere else after you opened it, so your
            changes were not saved. Choose which version to keep.
          </p>

          <section className="security-card">
            <h3>Load their version</h3>
            <p className="muted-copy">Shows the recipe as it is saved now. Your edits are discarded.</p>
            <div>
              <button type="button" className="btn btn-secondary" onClick={onLoadTheirs} disabled={busy}>
                Load their version
              </button>
            </div>
          </section>

          <section className="security-card">
            <h3>Keep my changes</h3>
            <p className="muted-copy">
              Saves your edits over the other change, which is then lost.
            </p>
            <div>
              <button type="button" className="btn btn-primary" onClick={onKeepMine} disabled={busy}>
                Keep my changes
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
