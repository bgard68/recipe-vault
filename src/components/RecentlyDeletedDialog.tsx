import { useRef, useState } from 'react';
import { useFocusAfter } from '../hooks/useFocusAfter';
import { useRecentlyDeleted } from '../hooks/useRecentlyDeleted';
import '../recentlyDeleted.css';
import type { RestoreDeleted } from '../types/deletedRecipe';
import { KEPT_FOR, LIST_FULL, NO_WAY_BACK, NOTHING_DELETED, removeAllQuestion } from '../utils/deletedMessages';
import { AskInPlace } from './AskInPlace';
import { DeletedRecipeRow, removeButtonId, restoreButtonId } from './DeletedRecipeRow';
import { DialogFrame } from './DialogFrame';
import { NotLoaded } from './NotLoaded';

const RETRY_ID = 'rd-retry';
const REMOVE_ALL_ID = 'rd-remove-all';
/** The question about all of them; otherwise it is the ID of a deleted recipe. */
const ALL = 'all';

interface RecentlyDeletedDialogProps {
  /** Puts a recipe back, in the recipe list too: useRecipeMutations' `handleRestore`. */
  restore: RestoreDeleted;
  /** Reads the recipe list again, after another device has put a recipe back or removed it. */
  refreshRecipes: () => void;
  onClose: () => void;
}

/**
 * The recipes deleted in the last 30 days, to put back or to delete for good. Only for an account: the demo
 * has no such list. Render it only while it is open: it reads the list when it appears, and keeps nothing.
 */
export function RecentlyDeletedDialog({ restore, refreshRecipes, onClose }: RecentlyDeletedDialogProps) {
  const deleted = useRecentlyDeleted({ restore, refreshRecipes });
  const { list, problem, busy } = deleted;
  const [asking, setAsking] = useState<string | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const focusAfter = useFocusAfter(busy || list.status === 'loading');
  const recipes = list.status === 'ready' ? list.recipes : [];

  /** Once the action has ended, focus goes to the first of these that is there, or else to the window. */
  const moveFocusTo = (...ids: string[]) =>
    focusAfter(
      () =>
        ids.map((id) => document.getElementById(id)).find((button) => button !== null) ??
        contentRef.current?.closest<HTMLElement>('.modal-panel')
    );
  /** To `own` while its row is still there, else to Restore in the next row, or in the previous one. */
  const moveFocusFrom = (at: number, own: string) => {
    const near = [recipes[at + 1], recipes[at - 1]].filter((one) => one !== undefined);
    moveFocusTo(own, ...near.map(({ deletedId }) => restoreButtonId(deletedId)));
  };

  // The frame gives this to the browser's Back too, which needs the false to know that the window stays.
  const close = () => {
    if (busy) return false;
    onClose();
    return true;
  };

  return (
    <DialogFrame
      title="Recently deleted"
      panelClassName="rd-window"
      onClose={close}
      onEscape={() => {
        if (asking !== null) setAsking(null);
        else close();
      }}
    >
      <div ref={contentRef} className="rd-content">
        {(list.status !== 'ready' || recipes.length > 0) && <p className="muted-copy">{KEPT_FOR}</p>}
        {list.status === 'ready' && list.full && <p className="muted-copy">{LIST_FULL}</p>}
        {/* Always in the page, or a screen reader may miss its text. */}
        <p className="rd-status" role="status">
          {deleted.status}
        </p>
        {list.status === 'failed' && (
          // In a box of its own, because the banner takes all the height that a column leaves it.
          <div>
            <NotLoaded
              id={RETRY_ID}
              text={list.problem}
              onRetry={() => {
                moveFocusTo(RETRY_ID);
                deleted.reload();
              }}
            />
          </div>
        )}
        {list.status === 'ready' && recipes.length === 0 && <p>{NOTHING_DELETED}</p>}
        {recipes.length > 0 && (
          <ul className="rd-list">
            {recipes.map((entry, at) => (
              <DeletedRecipeRow
                key={entry.deletedId}
                entry={entry}
                busy={busy}
                restoring={deleted.restoringId === entry.deletedId}
                problem={problem?.deletedId === entry.deletedId ? problem.text : undefined}
                asking={asking === entry.deletedId}
                onAsk={(isAsking) => setAsking(isAsking ? entry.deletedId : null)}
                onRestore={() => {
                  if (busy) return;
                  setAsking(null);
                  moveFocusFrom(at, restoreButtonId(entry.deletedId));
                  void deleted.putBack(entry);
                }}
                onRemove={() => {
                  moveFocusFrom(at, removeButtonId(entry.deletedId));
                  void deleted.remove(entry);
                }}
              />
            ))}
          </ul>
        )}
        {problem?.deletedId === null && (
          <p className="form-error" role="alert">
            {problem.text}
          </p>
        )}
        {recipes.length > 1 && (
          <div>
            <AskInPlace
              question={removeAllQuestion(recipes.length)}
              note={NO_WAY_BACK}
              confirmLabel="Delete all"
              busy={busy}
              asking={asking === ALL}
              onAsk={(isAsking) => setAsking(isAsking ? ALL : null)}
              onConfirm={() => {
                moveFocusTo(REMOVE_ALL_ID);
                void deleted.removeAll(() => setAsking(ALL));
              }}
            >
              {(askButton) => (
                <button {...askButton} id={REMOVE_ALL_ID} className="btn btn-danger-outline">
                  Delete all forever
                </button>
              )}
            </AskInPlace>
          </div>
        )}
      </div>
    </DialogFrame>
  );
}
