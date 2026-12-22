import { Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { DELETE_ALL_CONFIRMATION, type DeleteAllDataState } from '../hooks/useDeleteAllData';
import { INITIAL_FOCUS_ATTRIBUTE, useDialogFocus } from '../hooks/useDialogFocus';

/** Shown, with the delete button disabled, while a save, duplicate, import or restore runs. */
export const WAITING_FOR_WRITES_MESSAGE = 'Waiting for saves to finish…';

/** Shown, with the delete button disabled, while the recipe list is loading. */
export const WAITING_FOR_LOAD_MESSAGE = 'Waiting for your recipes to load…';

interface DeleteAllDataModalProps {
  /** The public demo has no account: its recipes are only in this browser. */
  isDemo?: boolean;
  busy: boolean;
  /** A recipe write is still in flight: the delete waits for it (see useDeleteAllData). */
  waitingForWrites?: boolean;
  /** The recipe list is loading: the delete waits for it too. */
  waitingForLoad?: boolean;
  errorMessage: string | null;
  onConfirm: (typed: string) => void;
  onClose: () => void;
}

/**
 * The modal wired to useDeleteAllData: shown while the dialog is open, busy while the delete is
 * in flight. App renders this, and so do the tests, so the wiring they check is App's own.
 */
export function DeleteAllDataDialog({ state, isDemo }: { state: DeleteAllDataState; isDemo?: boolean }) {
  if (!state.showDeleteAll) return null;
  return (
    <DeleteAllDataModal
      isDemo={isDemo}
      busy={state.deletingAll}
      waitingForWrites={state.waitingForWrites}
      waitingForLoad={state.waitingForLoad}
      errorMessage={state.deleteAllError}
      onConfirm={(typed) => void state.handleDeleteAll(typed)}
      onClose={state.closeDeleteAll}
    />
  );
}

export function DeleteAllDataModal({
  isDemo = false,
  busy,
  waitingForWrites = false,
  waitingForLoad = false,
  errorMessage,
  onConfirm,
  onClose,
}: DeleteAllDataModalProps) {
  const [typed, setTyped] = useState('');
  const panelRef = useRef<HTMLDivElement>(null);
  useDialogFocus(panelRef);
  const confirmed = typed === DELETE_ALL_CONFIRMATION;
  const waiting = waitingForWrites || waitingForLoad;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onClose]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (confirmed && !busy && !waiting) onConfirm(typed);
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-all-title"
      aria-describedby="delete-all-description"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div ref={panelRef} className="modal-panel modal-small" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="header-badges">
            <Trash2 size={20} className="accent-icon" />
            <h2 id="delete-all-title" className="modal-heading">
              Delete all my recipes
            </h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} disabled={busy} aria-label="Close delete all recipes">
            <X size={20} />
          </button>
        </div>

        <form className="form-scroll" onSubmit={submit}>
          <p id="delete-all-description" className="muted-copy">
            {isDemo ? 'Every demo recipe in this browser' : 'Every recipe in your account'} will be
            deleted permanently, including the samples. This cannot be undone. Export a backup first
            if you may want them back.
          </p>

          {errorMessage && (
            <div className="form-error" role="alert">
              {errorMessage}
            </div>
          )}

          <label className="field">
            <span>
              Type <strong>{DELETE_ALL_CONFIRMATION}</strong> to confirm
            </span>
            <input
              name="confirmDeleteAll"
              type="text"
              autoComplete="off"
              spellCheck={false}
              {...{ [INITIAL_FOCUS_ATTRIBUTE]: true }}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              disabled={busy}
            />
          </label>

          {waiting && (
            <p className="muted-copy" role="status">
              {waitingForWrites ? WAITING_FOR_WRITES_MESSAGE : WAITING_FOR_LOAD_MESSAGE}
            </p>
          )}

          <div className="modal-actions">
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button type="submit" className="btn btn-danger-outline" disabled={!confirmed || busy || waiting}>
              <Trash2 size={16} />
              {busy ? 'Deleting…' : 'Delete all my recipes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
