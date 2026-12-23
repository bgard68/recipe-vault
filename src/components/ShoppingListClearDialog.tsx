import { useEffect, useRef } from 'react';
import { useBackdropClose } from '../hooks/useBackdropClose';
import { useBackStep } from '../hooks/useBackStep';
import { INITIAL_FOCUS_ATTRIBUTE, useDialogFocus } from '../hooks/useDialogFocus';

interface ShoppingListClearDialogProps {
  count: number;
  onConfirm: () => void;
  onClose: () => void;
}

/** Asks before every item is removed. */
export function ShoppingListClearDialog({ count, onConfirm, onClose }: ShoppingListClearDialogProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  useDialogFocus(panelRef);
  const backdrop = useBackdropClose(onClose);
  useBackStep(onClose);

  useEffect(() => {
    // On document, as in SaveConflictDialog, so a window listener underneath does not get it too.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      className="modal-backdrop no-print"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="shopping-clear-title"
      aria-describedby="shopping-clear-description"
      {...backdrop}
    >
      <div ref={panelRef} className="modal-panel modal-small" tabIndex={-1}>
        <div className="modal-header">
          <h2 id="shopping-clear-title" className="modal-heading">
            Clear the shopping list?
          </h2>
        </div>
        <div className="form-scroll">
          <p id="shopping-clear-description" className="muted-copy">
            {count === 1 ? 'The item on the list' : `All ${count} items, checked or not,`} will be removed. This
            cannot be undone.
          </p>
          <div className="shopping-edit-buttons">
            <button type="button" className="btn btn-secondary" onClick={onClose} {...{ [INITIAL_FOCUS_ATTRIBUTE]: true }}>
              Cancel
            </button>
            <button type="button" className="btn btn-danger-outline" onClick={onConfirm}>
              Clear all
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
