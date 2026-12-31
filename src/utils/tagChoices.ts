// The recipes' own tags, to choose from under the search box.
import { holidayOf } from './holidays';
import { tagKey } from './recipeFilters';
import { fold } from './searchText';

/** A tag as it is shown after a '#'. It may have been saved with one. */
export const labelOf = (tag: string) => tag.trim().replace(/^#/, '').trim();

/** For tags as they are shown: a '#' that is left is part of the name. */
const isSameTag = (a: string, b: string) => fold(a) === fold(b);

/**
 * The tags of these recipes, the most used first, each once however it was typed. Not those of a
 * holiday, which have a group of their own.
 */
export function tagsIn(recipes: readonly { tags: readonly string[] }[]): string[] {
  const found = new Map<string, { label: string; uses: number }>();
  for (const { tags } of recipes) {
    const own = new Map(tags.filter((tag) => !holidayOf(tag)).map((tag) => [tagKey(tag), labelOf(tag)]));
    for (const [key, label] of own) {
      if (key !== '') found.set(key, { label: found.get(key)?.label ?? label, uses: (found.get(key)?.uses ?? 0) + 1 });
    }
  }
  return [...found.values()].sort((a, b) => b.uses - a.uses || a.label.localeCompare(b.label)).map(({ label }) => label);
}

/** The chosen tags with this one added, or without it if it was chosen. */
export function toggledTag(chosen: readonly string[], tag: string): string[] {
  const others = chosen.filter((other) => !isSameTag(other, tag));
  return others.length < chosen.length ? others : [...others, tag];
}

/** The chosen tags first, also one that no recipe has any more, or it could not be undone there. */
export const chosenFirst = (chosen: readonly string[], tags: readonly string[]): string[] => [
  ...chosen,
  ...tags.filter((tag) => !chosen.some((other) => isSameTag(other, tag))),
];
