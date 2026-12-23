import { useState, type Dispatch, type SetStateAction } from 'react';
import { ingredientRow, type IngredientRow } from '../utils/formRows';
import { parsePastedIngredient } from '../utils/pastedAmount';
import { withoutBullet } from '../utils/pastedText';

export interface UseQuickPasteOptions {
  ingredients: IngredientRow[];
  setIngredients: Dispatch<SetStateAction<IngredientRow[]>>;
}

export type QuickPaste = ReturnType<typeof useQuickPaste>;

/** '-1' and '+2': a sign right before a number may be meant, so such a line stays as it was typed. */
const SIGNED_NUMBER = /^[-+\u2013\u2014][\d\p{No}]/u;

/** The line as an ingredient: without its bullet, and without the check box in '- [ ] 1 onion'. */
function ingredientText(line: string): string {
  if (SIGNED_NUMBER.test(line)) return line;
  const text = withoutBullet(line);
  return text.startsWith('[') ? withoutBullet(text) : text;
}

/** One ingredient row per line that is not blank, or only a bullet. */
function pastedRows(text: string): IngredientRow[] {
  return text
    .split('\n')
    // A line copied from a table has tabs, which the reader does not expect.
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .map(ingredientText)
    .filter(Boolean)
    .map((line) => ingredientRow(parsePastedIngredient(line)));
}

/**
 * The ingredient list's "Quick paste list" box: whether it is open, and the text in it. The recipe
 * form holds it, not the box itself, because Save includes that text and closing asks about it.
 */
export function useQuickPaste({ ingredients, setIngredients }: UseQuickPasteOptions) {
  const [isOpen, setIsOpen] = useState(false);
  const [text, setText] = useState('');

  const close = () => {
    setIsOpen(false);
    setText('');
  };

  /**
   * Adds the pasted lines to the list, in place of its blank rows, and closes the box. Returns the
   * list as it now is, for a save in the same event; with no lines nothing changes.
   */
  const append = (): IngredientRow[] => {
    const pasted = pastedRows(text);
    if (pasted.length === 0) return ingredients;
    const all = [...ingredients.filter((row) => row.item.trim()), ...pasted];
    setIngredients(all);
    close();
    return all;
  };

  return {
    isOpen,
    /** Closing the box drops its text. */
    toggle: () => (isOpen ? close() : setIsOpen(true)),
    close,
    text,
    setText,
    hasText: text.trim() !== '',
    /** The rows append would add. */
    rows: () => pastedRows(text),
    append,
  };
}
