import type { Unsaved } from '../hooks/useUnsavedChanges';
import '../recipeFormFooter.css';

interface RecipeFormNewerNoteProps {
  /** The recipe was saved and the form stayed open; no save runs now, and no error is shown. */
  shown: boolean;
  /** What in the form is still not saved. */
  unsaved: Unsaved;
  /** The save was to update the demo as well, which waits for the rest. */
  demoWaits: boolean;
}

function noteText({ shown, unsaved, demoWaits }: RecipeFormNewerNoteProps): string {
  if (!shown) return '';
  // Only the form of a new recipe has that box, and a new recipe is not in the demo.
  if (unsaved === 'pastedText') {
    return "Your recipe is saved, but the text you pasted isn't in it. To use it, press Fill in the form.";
  }
  if (!unsaved) {
    return demoWaits
      ? "Your recipe is saved, but the demo isn't updated. Press Save and Update Demo."
      : '';
  }
  return demoWaits
    ? "Your recipe is saved, but your newest changes aren't, and the demo isn't updated. Press Save and Update Demo."
    : "Your recipe is saved, but your newest changes aren't. Press Save Changes.";
}

/**
 * Why the form is still open after a save that went well. It is above the buttons and not in the scrolling
 * part, so it is in sight wherever the user is typing, and neither moves the focus nor scrolls.
 */
export function RecipeFormNewerNote(props: RecipeFormNewerNoteProps) {
  // Always in the page: a live region added together with its text may not be announced. These two are what
  // role="status" stands for; the form's one status is the result of a pasted recipe.
  return (
    <p className="form-newer-note" aria-live="polite" aria-atomic="true">
      {noteText(props)}
    </p>
  );
}
