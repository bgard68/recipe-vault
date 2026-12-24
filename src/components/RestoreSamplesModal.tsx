import { RotateCcw, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { SampleRestoreMode } from '../api/sampleRestore';
import { useBackdropClose } from '../hooks/useBackdropClose';
import { useBackStep } from '../hooks/useBackStep';
import { useDialogFocus } from '../hooks/useDialogFocus';
import type { RestoreSamplesState } from '../hooks/useRestoreSamples';

interface RestoreSamplesModalProps {
  /** The public demo has no account to have started with the samples. */
  isDemo?: boolean;
  busy: boolean;
  errorMessage: string | null;
  onRestore: (mode: SampleRestoreMode) => void;
  onClose: () => void;
}

/**
 * The modal wired to useRestoreSamples: shown while the dialog is open, busy while a restore is
 * in flight. App renders this, and so do the tests, so the wiring they check is App's own.
 */
export function RestoreSamplesDialog({ restore, isDemo }: { restore: RestoreSamplesState; isDemo?: boolean }) {
  if (!restore.showRestoreSamples) return null;
  return (
    <RestoreSamplesModal
      isDemo={isDemo}
      busy={restore.restoringSamples}
      errorMessage={restore.restoreError}
      onRestore={(mode) => void restore.handleRestoreSamples(mode)}
      onClose={restore.closeRestoreSamples}
    />
  );
}

export function RestoreSamplesModal({
  isDemo = false,
  busy,
  errorMessage,
  onRestore,
  onClose,
}: RestoreSamplesModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  useDialogFocus(panelRef);
  const backdrop = useBackdropClose(() => {
    if (!busy) onClose();
  });
  useBackStep(() => {
    if (busy) return false;
    onClose();
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onClose]);

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="restore-samples-title"
      aria-describedby="restore-samples-description"
      {...backdrop}
    >
      <div ref={panelRef} className="modal-panel modal-small" tabIndex={-1}>
        <div className="modal-header">
          <div className="header-badges">
            <RotateCcw size={20} className="accent-icon" />
            <h2 id="restore-samples-title" className="modal-heading">
              Restore sample recipes
            </h2>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={busy}
            aria-label="Close restore sample recipes"
          >
            <X size={20} />
          </button>
        </div>

        <div className="form-scroll">
          <p id="restore-samples-description" className="muted-copy">
            Bring back the sample recipes {isDemo ? 'the demo' : 'every new account'} starts with.
            Recipes you created yourself are never changed.
          </p>

          {errorMessage && (
            <div className="form-error" role="alert">
              {errorMessage}
            </div>
          )}

          <section className="security-card">
            <h3>Add back missing samples</h3>
            <p className="muted-copy">
              Re-adds any sample recipe you deleted. Samples you edited stay as they are.
            </p>
            <div>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => onRestore('missing')}
                disabled={busy}
              >
                Add back missing samples
              </button>
            </div>
          </section>

          <section className="security-card danger-zone">
            <h3>Reset samples to original</h3>
            <p className="muted-copy">
              Also puts sample recipes you changed back to the original. Your changes to them will be
              lost, including notes, ratings and photos you added.
              {/* The server dates a reset sample as new, which ends its link. The demo cannot share. */}
              {!isDemo && ' Shared links to any sample recipe will stop working.'}
            </p>
            <div>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => onRestore('reset')}
                disabled={busy}
              >
                Reset samples to original
              </button>
            </div>
          </section>

          <div>
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
              Cancel
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
