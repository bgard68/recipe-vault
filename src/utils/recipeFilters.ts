import type { Recipe, RecipeCategory, SortOption } from '../types/recipe';

export interface RecipeFilters {
  search: string;
  category: 'All' | RecipeCategory;
  favoritesOnly: boolean;
  sortBy: SortOption;
}

/** A search split into its "#tag" words and the free text left once they are taken out. */
interface ParsedSearch {
  /** Tags the recipe must all carry, lower-cased, without the '#'. */
  tags: string[];
  /** The rest of the search, lower-cased and trimmed; matched as one phrase. */
  text: string;
}

/**
 * A "#" that starts the search or follows whitespace, then either a quoted tag - `#"gluten free"`,
 * which may hold spaces and ends at the next '"', or at the end of the search if the quote is
 * never closed - or a plain tag running to the next whitespace.
 */
const TAG_PATTERN = /(^|\s)#(?:"([^"]*)(?:"|$)|(\S*))/g;

/**
 * Splits a search into "#tag" words and free text. A word is a "#tag" when it starts with '#';
 * a tag with spaces is quoted right after the '#': `#"gluten free"`. A quote that is never
 * closed takes the rest of the search as the tag (`#"gluten free` is the tag "gluten free").
 * A quoted tag is trimmed. A bare '#', or `#""`, names no tag and is dropped. The free text
 * keeps its own spacing, so a search without any "#" is matched exactly as it was before tags
 * were understood. Text straight after a closing quote (`#"a"b`) is free text.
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
    )
    .trim();
  return { tags, text };
}

/**
 * The recipes that match the filters, in the chosen order. The search matches the title,
 * description, tags and ingredient names, case-insensitively. A "#word" in the search keeps
 * only recipes with a tag equal to that word (case-insensitive, whole tag, not a prefix, so
 * "#veg" does not pull in "vegan" and "vegetarian" alike); `#"gluten free"` does the same for a
 * tag with spaces; several "#words" must all match, and any other text must match as well.
 * Returns a new array; the input is not modified.
 */
export function filterAndSortRecipes(recipes: Recipe[], filters: RecipeFilters): Recipe[] {
  const { search, category, favoritesOnly, sortBy } = filters;
  const { tags: wantedTags, text: q } = parseSearch(search);
  const list = recipes.filter((r) => {
    if (category !== 'All' && r.category !== category) return false;
    if (favoritesOnly && !r.favorite) return false;
    if (wantedTags.length > 0) {
      // Tags are stored as typed, and neither the form nor the API strips a leading '#', so a
      // tag saved as "#vegan" must match "#vegan" just as a tag saved as "vegan" does.
      const own = r.tags.map((t) => t.trim().toLowerCase().replace(/^#/, ''));
      if (!wantedTags.every((t) => own.includes(t))) return false;
    }
    if (!q) return true;
    return (
      r.title.toLowerCase().includes(q) ||
      r.description.toLowerCase().includes(q) ||
      r.tags.some((t) => t.toLowerCase().includes(q)) ||
      r.ingredients.some((i) => i.item.toLowerCase().includes(q))
    );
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
