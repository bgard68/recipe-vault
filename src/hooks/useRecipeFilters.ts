import { useMemo, useState } from 'react';
import { countFavorites, filterAndSortRecipes } from '../utils/recipeFilters';
import type { Recipe, RecipeCategory, SortOption } from '../types/recipe';

/** The search box, category pills, favorites toggle and sort order, applied to the list. */
export function useRecipeFilters(recipes: Recipe[]) {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<'All' | RecipeCategory>('All');
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [sortBy, setSortBy] = useState<SortOption>('updated');

  const filteredRecipes = useMemo(
    () => filterAndSortRecipes(recipes, { search, category, favoritesOnly, sortBy }),
    [recipes, search, category, favoritesOnly, sortBy]
  );

  const favoriteCount = useMemo(() => countFavorites(recipes), [recipes]);

  const clearFilters = () => {
    setSearch('');
    setCategory('All');
    setFavoritesOnly(false);
  };

  return {
    search,
    setSearch,
    category,
    setCategory,
    favoritesOnly,
    toggleFavoritesOnly: () => setFavoritesOnly((v) => !v),
    sortBy,
    setSortBy,
    filteredRecipes,
    favoriteCount,
    clearFilters,
  };
}
