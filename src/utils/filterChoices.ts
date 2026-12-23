// Which filters the text in the search box could mean: "pasta din" is the word "pasta" and the start
// of "Dinner".
import { RECIPE_LIMITS } from './pastedLimits';
import { fold } from './searchText';

/** Only the end of the text can be the start of a name: at most a whole tag, with its '#' and a space after it. */
const LONGEST_NAME = RECIPE_LIMITS.MaxTagLength + 2;

/** Phones type a curly apostrophe, and people leave it out: "New Years". */
const plain = (text: string) => fold(text).replace(/'/g, '').replace(/\s+/g, ' ');

/** A tag in the making, `#"gluten f`: its words are the tag's. */
const isInOpenQuote = (search: string) => /#"[^"]*$/.test(search);

/**
 * Where in the search the start of this name was typed, or -1. It is the end of the text, from the
 * start of a word on; a space after the whole name does not matter, as phones add one.
 */
function typedAt(search: string, name: string): number {
  if (isInOpenQuote(search)) return -1;
  const wanted = plain(name);
  for (let i = Math.max(0, search.length - LONGEST_NAME); i < search.length; i++) {
    const startsWord = search[i].trim() !== '' && (i === 0 || search[i - 1].trim() === '');
    if (!startsWord) continue;
    const typed = plain(search.slice(i));
    if (typed !== '' && (wanted.startsWith(typed) || typed.trim() === wanted)) return i;
  }
  return -1;
}

/**
 * The names that the end of the search is the start of. All of them when no word is being typed: with
 * an empty box, or after a space.
 */
export function matchingNames(search: string, names: readonly string[]): string[] {
  const typed = names.filter((name) => typedAt(search, name) >= 0);
  if (typed.length > 0) return typed;
  const isBetweenWords = search === '' || (search.trimEnd() !== search && !isInOpenQuote(search));
  return isBetweenWords ? [...names] : [];
}

/** The search without the typed start of a name that was chosen. */
export function withoutTyped(search: string, name: string): string {
  const at = typedAt(search, name);
  return at < 0 ? search : search.slice(0, at);
}

/** The name the search ends with in full, however its apostrophe is typed. */
export function nameAtEnd(search: string, names: readonly string[]): string | undefined {
  return names.find((name) => {
    const at = typedAt(search, name);
    return at >= 0 && plain(search.slice(at)).trim() === plain(name);
  });
}

/** How many characters of the name the end of the search has typed; 0 when none. */
export function typedLength(search: string, name: string): number {
  const at = typedAt(search, name);
  if (at < 0) return 0;
  const typed = plain(search.slice(at)).trim();
  let length = 0;
  while (length < name.length && plain(name.slice(0, length)).length < typed.length) length++;
  return length;
}
