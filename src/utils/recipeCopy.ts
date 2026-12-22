// The title of a duplicated recipe, and the message shown once it is saved.
import type { Recipe } from '../types/recipe';
import { droppedLinksText } from './format';
import { RECIPE_LIMITS } from './pastedLimits';
import { shorten } from './pastedText';

const NAME_LENGTH = 40;

/** The title with the mark, cut so that the API does not refuse it for being too long. */
export const copyTitle = (title: string, mark: string): string =>
  shorten(title, RECIPE_LIMITS.MaxTitleLength - mark.length) + mark;

/** " (Copy)", or the first of " (Copy 2)", " (Copy 3)"... that gives a title not in the list. */
export function freeCopyMark(title: string, recipes: readonly Recipe[]): string {
  const taken = new Set(recipes.map((recipe) => recipe.title));
  let mark = ' (Copy)';
  for (let number = 2; taken.has(copyTitle(title, mark)); number++) mark = ` (Copy ${number})`;
  return mark;
}

interface SavedCopy {
  /** The original's title. */
  title: string;
  mark: string;
  droppedLinks: number;
  /** The search and filters hid the copy and were cleared. */
  filtersCleared: boolean;
  /** The original's window is on screen. */
  originalOpen: boolean;
}

/** Names the copy, and says which of the two recipes is open. */
export function copySavedMessage({ title, mark, droppedLinks, filtersCleared, originalOpen }: SavedCopy): string {
  const name = title.length > NAME_LENGTH ? `${shorten(title, NAME_LENGTH)}…` : title;
  const sentences = [`Copy saved as "${name}${mark}".`];
  if (droppedLinks > 0) sentences.push(`${droppedLinksText(droppedLinks)}.`);
  if (filtersCleared) sentences.push('The search and filters were cleared to show the copy.');
  if (originalOpen) sentences.push("You're still viewing the original.");
  return sentences.join(' ');
}
