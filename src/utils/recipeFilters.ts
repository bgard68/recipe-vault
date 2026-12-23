import type { Recipe, RecipeCategory, SortOption } from '../types/recipe';
import { holidayOf, type Holiday } from './holidays';
import { fold, isCloseTo, wordsOf } from './searchText';

export interface RecipeFilters {
  search: string;
  category: 'All' | RecipeCategory;
  /** One of HOLIDAYS; without it, recipes for any holiday or none. */
  holiday?: Holiday;
  favoritesOnly: boolean;
  /** Only what takes 30 minutes or less in all. */
  quickOnly?: boolean;
  /** Only what is marked Easy. */
  easyOnly?: boolean;
  /** The chosen tags, without the '#' of one saved with it; a recipe must have them all. */
  tags?: readonly string[];
  sortBy: SortOption;
}

/** A search split into its "#tag" words and the free text left once they are taken out. */
interface ParsedSearch {
  /** Tags the recipe must all carry, as `tagKey` gives them. */
  tags: string[];
  /** The words of the rest of the search, folded; the recipe must have them all. */
  words: string[];
}

/**
 * A "#" that starts the search or follows whitespace, then either a quoted tag - `#"gluten free"`,
 * which may hold spaces and ends at the next '"', or at the end of the search if the quote is
 * never closed - or a plain tag running to the next whitespace.
 */
const TAG_PATTERN = /(^|\s)#(?:"([^"]*)(?:"|$)|(\S*))/g;

/**
 * Splits a search into "#tag" words and other words. A word is a "#tag" when it starts with '#';
 * a tag with spaces is quoted right after the '#': `#"gluten free"`. A quote that is never
 * closed takes the rest of the search as the tag (`#"gluten free` is the tag "gluten free").
 * A quoted tag is trimmed. A bare '#', or `#""`, names no tag and is dropped. Text straight after
 * a closing quote (`#"a"b`) is an ordinary word.
 */
function parseSearch(search: string): ParsedSearch {
  const tags: string[] = [];
  const text = fold(search).replace(
    TAG_PATTERN,
    (_match, lead: string, quoted: string | undefined, plain: string | undefined) => {
      const tag = quoted !== undefined ? quoted.trim() : (plain ?? '');
      if (tag) tags.push(tag);
      return lead;
    }
  );
  // Each once: a long pasted text that repeats its words would be looked up again for every one.
  return { tags: [...new Set(tags)], words: [...new Set(text.split(/\s+/).filter(Boolean))] };
}

/**
 * A recipe's tag as it is compared. Tags are stored as typed, and neither the form nor the API strips
 * a leading '#', so a tag saved as "#vegan" must match "#vegan" just as "vegan" does.
 */
export const tagKey = (tag: string): string => fold(tag).trim().replace(/^#/, '').trim();

/** What "30 min or less" means. A recipe without any time says nothing about how long it takes. */
const QUICK_MINUTES = 30;
const isQuick = ({ prepTime, cookTime }: Recipe) => prepTime + cookTime > 0 && prepTime + cookTime <= QUICK_MINUTES;

/** Whether the recipe has what was chosen, and every tag that the search names. */
function hasChosen(r: Recipe, filters: RecipeFilters, searchedTags: string[]): boolean {
  const { category, holiday, favoritesOnly, quickOnly, easyOnly, tags = [] } = filters;
  if (category !== 'All' && r.category !== category) return false;
  if (holiday && !r.tags.some((t) => holidayOf(t) === holiday)) return false;
  if (favoritesOnly && !r.favorite) return false;
  if (quickOnly && !isQuick(r)) return false;
  if (easyOnly && r.difficulty !== 'Easy') return false;
  const wanted = [...tags.map(fold), ...searchedTags];
  if (wanted.length === 0) return true;
  const own = r.tags.map(tagKey);
  return wanted.every((t) => own.includes(t));
}

/** Whether every word is in the recipe; with `close`, one letter of a longer word may be off. */
function hasWords(r: Recipe, words: string[], close: boolean): boolean {
  if (words.length === 0) return true;
  const texts = [r.title, r.description, ...r.tags, ...r.ingredients.map((i) => i.item)].map(fold);
  const type = r.category.toLowerCase();
  const own = close ? wordsOf([type, ...texts].join(' ')) : [];
  return words.every(
    (word) =>
      type.startsWith(word) ||
      (word === 'easy' && r.difficulty === 'Easy') ||
      texts.some((t) => t.includes(word)) ||
      isCloseTo(word, own)
  );
}

function sortRecipes(recipes: Recipe[], sortBy: SortOption): Recipe[] {
  return [...recipes].sort((a, b) => {
    switch (sortBy) {
      case 'title':
        return a.title.localeCompare(b.title);
      case 'quickest':
        return a.prepTime + a.cookTime - (b.prepTime + b.cookTime);
      case 'rating':
        return b.rating - a.rating || b.updatedAt.localeCompare(a.updatedAt);
      case 'updated':
      default:
        return b.updatedAt.localeCompare(a.updatedAt);
    }
  });
}

/**
 * The recipes that match the filters, in the chosen order. The search matches the title, type,
 * description, tags and ingredient names, whatever their case and accents: every word must be in one
 * of them, also as part of a longer word; two words may be in different ones. The type is matched from
 * its start only, or "king" would find everything of the type Baking, and "easy" also finds the easy
 * recipes. A "#word" in the search keeps only recipes with a tag equal to that word (whole tag, not a
 * prefix, so "#veg" does not pull in "vegan" and "vegetarian" alike); `#"gluten free"` does the same
 * for a tag with spaces; several "#words" must all match, and the other words must match as well.
 * Returns a new array; the input is not modified.
 */
export function filterAndSortRecipes(recipes: Recipe[], filters: RecipeFilters): Recipe[] {
  const { tags, words } = parseSearch(filters.search);
  const list = recipes.filter((r) => hasChosen(r, filters, tags) && hasWords(r, words, false));
  return sortRecipes(list, filters.sortBy);
}

export interface FoundRecipes {
  recipes: Recipe[];
  /** No recipe matched the search as it is typed: these do with one letter of a word changed. */
  areClose: boolean;
}

/** The same, but a search that finds nothing is tried once more for a mistyped letter: "spagetti". */
export function findRecipes(recipes: Recipe[], filters: RecipeFilters): FoundRecipes {
  const exact = filterAndSortRecipes(recipes, filters);
  const { tags, words } = parseSearch(filters.search);
  if (exact.length > 0 || words.length === 0) return { recipes: exact, areClose: false };
  const close = recipes.filter((r) => hasChosen(r, filters, tags) && hasWords(r, words, true));
  return { recipes: sortRecipes(close, filters.sortBy), areClose: close.length > 0 };
}

export function countFavorites(recipes: Recipe[]): number {
  return recipes.filter((r) => r.favorite).length;
}
