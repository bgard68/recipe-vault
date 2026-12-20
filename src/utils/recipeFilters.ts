import type { Recipe, RecipeCategory, SortOption } from '../types/recipe';

export interface RecipeFilters {
  search: string;
  category: 'All' | RecipeCategory;
  favoritesOnly: boolean;
  sortBy: SortOption;
}

/**
 * The recipes that match the filters, in the chosen order. The search matches the title,
 * description, tags and ingredient names, case-insensitively. Returns a new array; the input
 * is not modified.
 */
export function filterAndSortRecipes(recipes: Recipe[], filters: RecipeFilters): Recipe[] {
  const { search, category, favoritesOnly, sortBy } = filters;
  const q = search.trim().toLowerCase();
  const list = recipes.filter((r) => {
    if (category !== 'All' && r.category !== category) return false;
    if (favoritesOnly && !r.favorite) return false;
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
