// What the text typed in the recipe form's tag box stands for.
import { tagsFrom } from './buildRecipeInput';
import { holidayOf } from './holidays';
import { tagKey } from './recipeFilters';

/** Whether both stand for one tag, however they are typed: "#Vegan" and "vegan", "New Years" and "new year's". */
export function isSameTag(a: string, b: string): boolean {
  const holiday = holidayOf(a);
  return holiday ? holiday === holidayOf(b) : tagKey(a) === tagKey(b);
}

export const hasTag = (tags: readonly string[], tag: string): boolean => tags.some((other) => isSameTag(other, tag));

/** A typed tag without the '#' it may start with, which the app puts there itself; '' for only a '#'. */
export const withoutHash = (typed: string): string => typed.trim().replace(/^#+/, '').trim();

/**
 * The tags with those of the text added, which commas may separate. A holiday, or a tag the user has
 * already (`known`), is added in the spelling it has there; one that is picked is not added again.
 */
export function withTyped(picked: readonly string[], text: string, known: readonly string[]): string[] {
  const tags = [...picked];
  for (const typed of tagsFrom(text).map(withoutHash).filter(Boolean)) {
    const existing = holidayOf(typed)?.tag ?? known.find((tag) => isSameTag(tag, typed))?.toLowerCase();
    const tag = existing ?? typed;
    if (!hasTag(tags, tag)) tags.push(tag);
  }
  return tags;
}
