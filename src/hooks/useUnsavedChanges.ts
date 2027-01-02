import { useEffect, useRef, useState } from 'react';
import type { RecipeInput } from '../types/recipe';
import { buildRecipeInput, type RecipeFormFields } from '../utils/buildRecipeInput';
import type { PasteRecipeBox } from './usePasteRecipe';
import type { QuickPaste } from './useQuickPaste';
import type { RecipePhoto } from './useRecipePhoto';

/** Everything the recipe form holds. */
interface FormContent {
  fields: RecipeFormFields;
  quickPaste: Pick<QuickPaste, 'hasText' | 'rows'>;
  pasteRecipe: Pick<PasteRecipeBox, 'text' | 'hasText' | 'filledNotes' | 'forgetNotes'>;
  photo: Pick<RecipePhoto, 'change' | 'preparing' | 'noteSaved'>;
}

/** What a save sent, compared with the form as it is when the save ends. */
interface SentForm {
  /** Something was typed since that the save did not send. */
  hasNewer: () => boolean;
  /**
   * Call once it is saved. Returns true when the form has to stay open for something newer, which from
   * then on is what counts as unsaved.
   */
  staysOpen: () => boolean;
}

/**
 * What closing the form would lose. `pastedText`: nothing but text in the "Paste a recipe" box, which Save does
 * not send.
 */
export type Unsaved = 'changes' | 'pastedText' | null;

/** What saving these fields would send, as a string that compares by value. */
const savedForm = (fields: RecipeFormFields) => JSON.stringify(buildRecipeInput(fields));

/**
 * Whether the recipe form holds changes that closing it would throw away: what Save would send
 * now differs from what is saved, or from what it would have sent when the form opened. It is derived
 * from the values rather than flagged by each control, so a star click, a removed step or a pasted
 * ingredient list counts without anyone remembering to mark it. An edit that Save would not send either -
 * a blank row, trailing spaces - is not a change worth asking about.
 *
 * Text still in a paste box is not in the fields yet, but would be lost all the same. So would a photo.
 */
export function useUnsavedChanges({ fields, quickPaste, pasteRecipe, photo }: FormContent) {
  const form = savedForm(fields);
  const [saved, setSaved] = useState(form);
  const [stayedOpen, setStayedOpen] = useState(false);
  let unsaved: Unsaved = null;
  if (form !== saved || photo.change !== null || photo.preparing || quickPaste.hasText) unsaved = 'changes';
  else if (pasteRecipe.hasText) unsaved = 'pastedText';

  const current = { form, quickPasteRows: quickPaste.rows().length, pastedText: pasteRecipe.text };
  // A save ends long after the render it was started in, and needs the form as it is then.
  const latest = useRef(current);
  useEffect(() => {
    latest.current = current;
  });

  /** Call with what is about to be sent, after the quick-paste lines became rows of it. */
  const sending = (input: RecipeInput): SentForm => {
    const sent = { form: JSON.stringify(input), quickPasteRows: 0, pastedText: pasteRecipe.text };
    const shownNotes = pasteRecipe.filledNotes;
    // Those rows are on screen only after the next render, and a save can end before it.
    latest.current = sent;
    // The photo is left out: it cannot be changed during a save (usePhotoInput, RecipePhotoField).
    const hasNewer = () => {
      const now = latest.current;
      // Text that was in the box before the first save does not keep the form open. Once the form has stayed
      // open it does: the next save does not send it either, and the user was told that it is not saved.
      const keepsPaste = now.pastedText.trim() !== '' && (stayedOpen || now.pastedText !== sent.pastedText);
      return now.form !== sent.form || now.quickPasteRows > 0 || keepsPaste;
    };
    const staysOpen = () => {
      if (!hasNewer()) return false;
      setSaved(sent.form);
      setStayedOpen(true);
      photo.noteSaved();
      pasteRecipe.forgetNotes(shownNotes);
      return true;
    };
    return { hasNewer, staysOpen };
  };

  return {
    unsaved,
    /** A save went well, and the form stayed open for what was typed meanwhile. */
    stayedOpen,
    sending,
  };
}
