import { useState } from 'react';
import { buildRecipeInput, type RecipeFormFields } from '../utils/buildRecipeInput';

/** What saving these fields would send, as a string that compares by value. */
const savedForm = (fields: RecipeFormFields) => JSON.stringify(buildRecipeInput(fields));

/**
 * Whether the recipe form holds changes that closing it would throw away: what Save would send
 * now differs from what it would have sent when the form opened. It is derived from the values
 * rather than flagged by each control, so a star click, a removed step or a pasted ingredient
 * list counts without anyone remembering to mark it. An edit that Save would not send either -
 * a blank row, trailing spaces - is not a change worth asking about.
 */
export function useUnsavedChanges(fields: RecipeFormFields): boolean {
  const [opened] = useState(() => savedForm(fields));
  return savedForm(fields) !== opened;
}
