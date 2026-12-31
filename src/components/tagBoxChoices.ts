import { withoutTyped } from '../utils/filterChoices';
import { HOLIDAYS, holidayOf } from '../utils/holidays';
import { labelOf } from '../utils/tagChoices';
import { hasTag, isSameTag, withoutHash } from '../utils/typedTags';
import type { FilterGroup } from './searchChoices';

/** Few enough to stay above a phone's keyboard. Typing more finds the others. */
const TAGS_OFFERED = 5;

/** A tag as the search bar shows it: a holiday by its name, any other after a '#'. */
export const tagName = (tag: string): string => holidayOf(tag)?.name ?? `#${labelOf(tag)}`;

/**
 * What the text in the recipe form's tag box offers: the known tags and the holidays that start with
 * it and are not picked, and to add it as a new tag when it is none of them. The whole text is one
 * tag, unlike in the search box, where only its end can be the start of a name.
 */
export function tagGroups(
  text: string,
  picked: readonly string[],
  known: readonly string[],
  add: (tag: string) => void
): FilterGroup[] {
  const typed = withoutHash(text);
  if (typed === '') return [];
  const isMatch = (tag: string) => isSameTag(tag, typed) || withoutTyped(typed, tag) === '';
  // An imported tag can have a comma in it, and would be added as two.
  const ownTags = known.filter((tag) => !holidayOf(tag) && !tag.includes(','));
  const tags = [...ownTags, ...HOLIDAYS.map(({ tag }) => tag)]
    .filter((tag) => !hasTag(picked, tag) && isMatch(tag))
    // The one typed in full is never among those left out.
    .sort((a, b) => Number(isSameTag(b, typed)) - Number(isSameTag(a, typed)))
    .slice(0, TAGS_OFFERED);

  const choiceOf = (tag: string) => ({ name: tagName(tag), chosen: false, toggle: () => add(tag) });
  const isNew = !hasTag([...picked, ...tags], typed);
  return [
    { name: 'Tags', choices: tags.filter((tag) => !holidayOf(tag)).map(choiceOf) },
    { name: 'Holiday', choices: tags.filter((tag) => holidayOf(tag)).map(choiceOf) },
    {
      name: 'New',
      // In lower case, as it is saved.
      choices: isNew
        ? [{ name: `Add "${typed.toLowerCase()}"`, chosen: false, isAction: true, toggle: () => add(typed) }]
        : [],
    },
  ].filter(({ choices }) => choices.length > 0);
}
