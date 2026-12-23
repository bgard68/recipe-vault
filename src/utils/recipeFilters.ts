import type { Recipe, RecipeCategory, SortOption } from '../types/recipe';
import { holidayOf, type Holiday } from './holidays';

export interface RecipeFilters {
  search: string;
  category: 'All' | RecipeCategory;
  /** One of HOLIDAYS; without it, recipes for any holiday or none. */
  holiday?: Holiday;
  favoritesOnly: boolean;
  sortBy: SortOption;
}

/** A search split into its "#tag" words and the free text left once they are taken out. */
interface ParsedSearch {
  /** Tags the recipe must all carry, lower-cased, without the '#'. */
  tags: string[];
  /** The words of the rest of the search, lower-cased; the recipe must have them all. */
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
  const text = search
    .toLowerCase()
    .replace(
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
 * The recipes that match the filters, in the chosen order. The search matches the title, type,
 * description, tags and ingredient names, case-insensitively: every word must be in one of them,
 * also as part of a longer word; two words may be in different ones. The type is matched from its
 * start only, or "king" would find everything of the type Baking. A "#word" in the search keeps
 * only recipes with a tag equal to that word (case-insensitive, whole tag, not a prefix, so
 * "#veg" does not pull in "vegan" and "vegetarian" alike); `#"gluten free"` does the same for a
 * tag with spaces; several "#words" must all match, and the other words must match as well.
 * Returns a new array; the input is not modified.
 */
export function filterAndSortRecipes(recipes: Recipe[], filters: RecipeFilters): Recipe[] {
  const { search, category, holiday, favoritesOnly, sortBy } = filters;
  const { tags: wantedTags, words } = parseSearch(search);
  const list = recipes.filter((r) => {
    if (category !== 'All' && r.category !== category) return false;
    if (holiday && !r.tags.some((t) => holidayOf(t) === holiday)) return false;
    if (favoritesOnly && !r.favorite) return false;
    if (wantedTags.length > 0) {
      // Tags are stored as typed, and neither the form nor the API strips a leading '#', so a
      // tag saved as "#vegan" must match "#vegan" just as a tag saved as "vegan" does.
      const own = r.tags.map((t) => t.trim().toLowerCase().replace(/^#/, ''));
      if (!wantedTags.every((t) => own.includes(t))) return false;
    }
    if (words.length === 0) return true;
    const searched = [r.title, r.description, ...r.tags, ...r.ingredients.map((i) => i.item)].map((t) => t.toLowerCase());
    const type = r.category.toLowerCase();
    return words.every((word) => type.startsWith(word) || searched.some((t) => t.includes(word)));
  });

  return [...list].sort((a, b) => {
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

export function countFavorites(recipes: Recipe[]): number {
  return recipes.filter((r) => r.favorite).length;
}
