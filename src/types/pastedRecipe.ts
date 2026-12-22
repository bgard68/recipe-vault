import type { RecipeInput } from './recipe';

/**
 * What reading a pasted recipe gives: a draft for the recipe form, never something to save as it
 * is. Every text is plain text within the API's limits; the user checks it in the form first.
 */
export type PastedRecipeResult =
  | {
      ok: true;
      /** Only the fields that were found; the form keeps its defaults for the rest. */
      draft: Partial<Omit<RecipeInput, 'rating' | 'favorite'>>;
      /** Short notes for the user on what was missing, shortened or left out. */
      warnings: string[];
    }
  | {
      ok: false;
      /** Why nothing could be read, in words for the user. */
      message: string;
    };
