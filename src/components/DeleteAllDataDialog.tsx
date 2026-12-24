import { Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { DELETE_ALL_CONFIRMATION, type DeleteAllDataState } from '../hooks/useDeleteAllData';
import { useBackdropClose } from '../hooks/useBackdropClose';
import { useBackStep } from '../hooks/useBackStep';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { deleteButtonLabel, waitReason, type DataPart, type DocumentPart, type PartCounts } from '../utils/deleteParts';
import { DeleteChoices } from './DeleteChoices';

/** Shown, with the delete button disabled, while a save, duplicate, import or restore runs. */
export const WAITING_FOR_WRITES_MESSAGE = 'Waiting for saves to finish…';

/** Shown, with the delete button disabled, while the recipe list is loading. */
export const WAITING_FOR_LOAD_MESSAGE = 'Waiting for your recipes to load…';

/** Shown after a failure, while the choices and the typed word are still there. */
export const AFTER_FAILURE_MESSAGE =
  'Some of what you chose may already be deleted. Press the button again to finish.';

/** Shown when DELETE is typed and nothing is ticked. */
export const NOTHING_CHOSEN_MESSAGE = 'Choose what to delete first.';

interface DeleteAllDataModalProps {
  /** The public demo has no account: its data is only in this browser. */
  isDemo?: boolean;
  busy: boolean;
  /** A recipe write is still in flight: deleting the recipes waits for it (see useDeleteAllData). */
  waitingForWrites?: boolean;
  /** The recipe list is loading: deleting the recipes waits for it too. */
  waitingForLoad?: boolean;
  /** The documents with a change still being saved: deleting one of them waits for that. */
  savingDocuments?: readonly DocumentPart[];
  counts?: PartCounts;
  errorMessage: string | null;
  onConfirm: (typed: string, chosen: readonly DataPart[]) => void;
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
      savingDocuments={state.savingDocuments}
      counts={state.counts}
      errorMessage={state.deleteAllError}
      onConfirm={(typed, chosen) => void state.handleDeleteAll(typed, chosen)}
      onClose={state.closeDeleteAll}
    />
  );
}

export function DeleteAllDataModal({
  isDemo = false,
  busy,
  waitingForWrites = false,
  waitingForLoad = false,
  savingDocuments = [],
  counts = {},
  errorMessage,
  onConfirm,
  onClose,
}: DeleteAllDataModalProps) {
  const [chosen, setChosen] = useState<readonly DataPart[]>([]);
  const [typed, setTyped] = useState('');
  const panelRef = useRef<HTMLDivElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const retrying = useRef(false);
  useDialogFocus(panelRef);
  const backdrop = useBackdropClose(() => {
    if (!busy) onClose();
  });
  useBackStep(() => {
    if (busy) return false;
    onClose();
  });
  const confirmed = typed === DELETE_ALL_CONFIRMATION;
  const waiting = waitReason(chosen, { waitingForWrites, waitingForLoad, savingDocuments });
  const ready = confirmed && chosen.length > 0 && !busy && waiting === null;

  // One line, the first that applies.
  let status = '';
  if (waiting !== null) status = waiting === 'saves' ? WAITING_FOR_WRITES_MESSAGE : WAITING_FOR_LOAD_MESSAGE;
  else if (errorMessage) status = AFTER_FAILURE_MESSAGE;
  else if (confirmed && chosen.length === 0) status = NOTHING_CHOSEN_MESSAGE;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onClose]);

  // Every control is disabled while the delete runs, and a browser drops the focus of a disabled
  // one to the page, so the panel keeps it. After a failure the error and the button come into
  // view, and the button takes focus once it can be pressed: after a failed recipe delete it first
  // waits for the list. A user who has moved the focus meanwhile is left alone.
  useEffect(() => {
    const panel = panelRef.current;
    if (busy) {
      retrying.current = true;
      panel?.focus({ preventScroll: true });
      return;
    }
    if (!retrying.current) return;
    if (ready) retrying.current = false;
    if (document.activeElement !== panel) return;
    submitRef.current?.scrollIntoView({ block: 'nearest' });
    if (ready) submitRef.current?.focus();
  }, [busy, ready]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ready) onConfirm(typed, chosen);
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-all-title"
      aria-describedby="delete-all-description"
      {...backdrop}
    >
      <div ref={panelRef} className="modal-panel modal-small" tabIndex={-1}>
        <div className="modal-header">
          <div className="header-badges">
            <Trash2 size={20} className="accent-icon" />
            <h2 id="delete-all-title" className="modal-heading">
              {isDemo ? 'Delete my demo data' : 'Delete my data'}
            </h2>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={busy}
            aria-label={isDemo ? 'Close delete my demo data' : 'Close delete my data'}
          >
            <X size={20} />
          </button>
        </div>

        <form className="form-scroll" onSubmit={submit}>
          <p id="delete-all-description" className="muted-copy">
            {isDemo
              ? 'What you choose is deleted from this browser permanently.'
              : 'What you choose is deleted permanently.'}{' '}
            This cannot be undone. Export first if you may want your recipes back. The export has
            your recipes and photos, not the meal plan or shopping list.
            {!isDemo && ' Your sign-in account is not deleted.'}
          </p>

          <DeleteChoices chosen={chosen} onChange={setChosen} counts={counts} disabled={busy} isDemo={isDemo} />

          <label className="field">
            <span>
              Type <strong>{DELETE_ALL_CONFIRMATION}</strong> to confirm
            </span>
            <input
              name="confirmDeleteAll"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              disabled={busy}
            />
          </label>

          {/* Beside the button that tries again, so that a small screen shows both. */}
          {errorMessage && (
            <div className="form-error" role="alert">
              {errorMessage}
            </div>
          )}

          {/* Always in the page, or a screen reader may miss its text. */}
          <p className="muted-copy" role="status">
            {status}
          </p>

          <div className="modal-actions">
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button ref={submitRef} type="submit" className="btn btn-danger-outline" disabled={!ready}>
              <Trash2 size={16} />
              {busy ? 'Deleting…' : deleteButtonLabel(chosen)}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
