import { ClipboardPaste } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import type { PasteRecipeBox } from '../hooks/usePasteRecipe';

/**
 * The new-recipe form's "Paste a recipe" button and the box it opens. The pasted text and the
 * parser's messages are only ever shown as text. What happens to them is in usePasteRecipe, which
 * the form calls, because closing the form asks about text left in the box. `saveLabel` is the words on
 * the form's Save button.
 */
export function PasteRecipe({ box, saveLabel }: { box: PasteRecipeBox; saveLabel: string }) {
  const { isOpen, open, close, text, changeText, error, filledNotes, fill } = box;
  const openButtonRef = useRef<HTMLButtonElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);

  const cancel = () => {
    close();
    openButtonRef.current?.focus();
  };

  return (
    <div
      className="paste-recipe"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !isOpen) return;
        // While the box is open, Escape here closes it only, not the form around it.
        e.stopPropagation();
        cancel();
      }}
    >
      <button
        ref={openButtonRef}
        type="button"
        className="btn btn-secondary"
        aria-expanded={isOpen}
        onClick={isOpen ? cancel : open}
      >
        <ClipboardPaste size={16} /> Paste a recipe
      </button>

      {isOpen && (
        <div className="bulk-paste-box">
          <label className="field paste-recipe-field">
            <span>Recipe text</span>
            <textarea
              ref={textRef}
              name="pastedRecipe"
              rows={8}
              value={text}
              onChange={(e) => changeText(e.target.value)}
              aria-describedby={error ? `${id}-error ${id}-help` : `${id}-help`}
              aria-invalid={error !== null}
              autoComplete="off"
              spellCheck={false}
              autoFocus
            />
          </label>
          <p id={`${id}-help`} className="muted-copy">
            Paste the whole recipe, not just a link. Have a photo? Copy the text from it with your
            phone, then paste it here. Nothing is saved until you press {saveLabel}.
          </p>
          {error && (
            <div ref={errorRef} id={`${id}-error`} className="form-error" role="alert">
              {error}
            </div>
          )}
          <div className="paste-recipe-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                // Without scrolling: the error below the box is what must be in view.
                if (!fill()) textRef.current?.focus({ preventScroll: true });
              }}
            >
              Fill in the form
            </button>
            {/* Named apart from the form's own Cancel button. */}
            <button type="button" className="btn btn-ghost" aria-label="Cancel pasting" onClick={cancel}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Always in the page: a live region added together with its text may not be announced. */}
      <div role="status">
        {filledNotes && (
          <div className="alert-banner alert-info paste-recipe-result">
            <p>The form is filled in from the pasted recipe. Check it, then press {saveLabel} to save it.</p>
            {filledNotes.length > 0 && (
              <ul>
                {filledNotes.map((note, index) => (
                  <li key={index}>{note}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
