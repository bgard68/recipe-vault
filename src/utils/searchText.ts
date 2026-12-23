// How a word of a search is compared with the text of a recipe.

const ACCENTS = /[\u0300-\u036f]/g;

/** Text as it is compared: "Crème" and "creme" are the same, and so are a curly and a straight apostrophe. */
export function fold(text: string): string {
  const lower = text.toLowerCase();
  // Most text is plain, and this runs over every recipe at every key.
  if (!/[^ -~\t\n\r]/.test(lower)) return lower;
  return lower.normalize('NFD').replace(ACCENTS, '').normalize('NFC').replace(/’/g, "'");
}

/** The words of a folded text, without what stands between them. */
export const wordsOf = (text: string): string[] => text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Shorter words are one letter away from too many others: "rice", "ice" and "nice". */
const MAY_BE_MISTYPED = /^\p{L}{5,}$/u;

/**
 * Whether the word starts as typed but for one letter: a wrong one, a missing one or one too many. The
 * first letter must be right, as it nearly always is: "inner" is not a way to ask for "dinner".
 */
function startsOneOff(word: string, typed: string): boolean {
  let same = 0;
  while (same < typed.length && typed[same] === word[same]) same++;
  if (same === 0) return false;
  const isWrong = word.startsWith(typed.slice(same + 1), same + 1);
  const isMissing = word.startsWith(typed.slice(same), same + 1);
  const isTooMany = word.startsWith(typed.slice(same + 1), same);
  return isWrong || isMissing || isTooMany;
}

/** Whether one of these words is, or starts with, the typed one but for a single letter. */
export const isCloseTo = (typed: string, words: readonly string[]): boolean =>
  MAY_BE_MISTYPED.test(typed) && words.some((word) => startsOneOff(word, typed));
