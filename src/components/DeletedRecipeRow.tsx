import { Trash2 } from 'lucide-react';
import type { DeletedRecipeEntry } from '../types/deletedRecipe';
import { userLocale } from '../utils/calendarDays';
import { NO_WAY_BACK, removeQuestion, whenDeletedText } from '../utils/deletedMessages';
import { ignoreHeldEnter } from '../utils/ignoreHeldEnter';
import { AskInPlace } from './AskInPlace';

export const restoreButtonId = (deletedId: string) => `rd-restore-${deletedId}`;
export const removeButtonId = (deletedId: string) => `rd-remove-${deletedId}`;

/** Under the last row in view the reason would appear below the edge of the window. */
const scrollIntoView = (element: HTMLElement | null) => element?.scrollIntoView({ block: 'nearest' });

interface DeletedRecipeRowProps {
  entry: DeletedRecipeEntry;
  /** An action runs, here or in another row. */
  busy: boolean;
  /** This recipe is being put back. */
  restoring: boolean;
  /** Why the last action on this recipe failed. */
  problem?: string;
  asking: boolean;
  onAsk: (asking: boolean) => void;
  onRestore: () => void;
  onRemove: () => void;
}

/** One recipe in Recently deleted, or the question before it is deleted for good. */
export function DeletedRecipeRow(props: DeletedRecipeRowProps) {
  const { entry, busy, restoring, problem, asking, onAsk, onRestore, onRemove } = props;
  const { deletedId, title } = entry;
  return (
    <li className="rd-row">
      <AskInPlace
        question={removeQuestion(title)}
        note={NO_WAY_BACK}
        confirmLabel="Delete forever"
        busy={busy}
        asking={asking}
        onAsk={onAsk}
        onConfirm={onRemove}
      >
        {(askButton) => (
          <>
            <div className="rd-about">
              <h3>{title}</h3>
              <p className="muted-copy">{whenDeletedText(entry, new Date(), userLocale())}</p>
            </div>
            <div className="rd-actions">
              {/* While it runs it keeps the focus, so it is not disabled as the others are. */}
              <button
                id={restoreButtonId(deletedId)}
                type="button"
                className="btn btn-secondary"
                aria-label={`${restoring ? 'Restoring…' : 'Restore'} ${title}`}
                disabled={busy && !restoring}
                aria-disabled={restoring || undefined}
                // Once this row is gone the next one has the focus, and has moved under the pointer.
                onKeyDown={ignoreHeldEnter}
                onClick={(e) => {
                  if (e.detail <= 1) onRestore();
                }}
              >
                {restoring ? 'Restoring…' : 'Restore'}
              </button>
              <button
                {...askButton}
                id={removeButtonId(deletedId)}
                className="icon-btn"
                title="Delete forever"
                aria-label={`Delete ${title} forever`}
              >
                <Trash2 size={18} aria-hidden="true" />
              </button>
            </div>
          </>
        )}
      </AskInPlace>
      {problem && (
        <p ref={scrollIntoView} className="form-error" role="alert">
          {problem}
        </p>
      )}
    </li>
  );
}
