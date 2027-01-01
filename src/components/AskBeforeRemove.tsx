import { useEffect, useId, useRef, type ReactNode, type RefObject } from 'react';
import type { Publication } from '../types/publicRecipe';
import { COPIES_STAY, OWN_RECIPE_STAYS, removeQuestion } from '../utils/publicationMessages';

/** For the button that asks. Its text and class are the caller's. */
interface RemoveButtonProps {
  ref: RefObject<HTMLButtonElement | null>;
  type: 'button';
  disabled: boolean;
  onClick: () => void;
}

interface AskBeforeRemoveProps {
  publication: Publication;
  /** An action runs. */
  busy: boolean;
  asking: boolean;
  onAsk: (asking: boolean) => void;
  onRemove: () => void;
  /** The usual buttons, which the question takes the place of. */
  children: (removeButton: RemoveButtonProps) => ReactNode;
}

/** Asks before a public recipe is removed, as RecipeDetailFooter does before a delete. */
export function AskBeforeRemove({ publication, busy, asking, onAsk, onRemove, children }: AskBeforeRemoveProps) {
  const id = useId();
  const questionRef = useRef<HTMLDivElement>(null);
  const removeRef = useRef<HTMLButtonElement>(null);
  const wasAsking = useRef(false);
  // The question gets the focus, not its Remove, which a held Enter key would press. After Cancel the
  // button that asked has it again; after Remove that is disabled, and the caller sees to the focus.
  useEffect(() => {
    if (asking) questionRef.current?.focus();
    else if (wasAsking.current) removeRef.current?.focus();
    wasAsking.current = asking;
  }, [asking]);

  if (!asking) return children({ ref: removeRef, type: 'button', disabled: busy, onClick: () => onAsk(true) });
  return (
    <div
      ref={questionRef}
      className="confirm-delete"
      role="group"
      aria-labelledby={id}
      aria-describedby={publication.forNewAccounts ? `${id}-copies` : undefined}
      tabIndex={-1}
    >
      <div className="confirm-delete-text">
        <span id={id} className="confirm-delete-question">
          <strong>{removeQuestion(publication.title)}</strong> {OWN_RECIPE_STAYS}
        </span>
        {publication.forNewAccounts && <span id={`${id}-copies`}> {COPIES_STAY}</span>}
      </div>
      <div className="confirm-delete-actions">
        <button
          type="button"
          className="btn btn-danger"
          disabled={busy}
          onClick={(e) => {
            // The second click of a double click on the button that asked can land here: it is no answer.
            if (e.detail > 1) return;
            onAsk(false);
            onRemove();
          }}
        >
          Remove
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => onAsk(false)}>
          Cancel
        </button>
      </div>
    </div>
  );
}
