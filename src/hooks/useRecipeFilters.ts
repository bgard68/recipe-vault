import { useEffect, useMemo, useRef, useState } from 'react';
import { HOLIDAYS, holidaysIn, type Holiday } from '../utils/holidays';
import { countFavorites, filterAndSortRecipes } from '../utils/recipeFilters';
import type { Recipe, RecipeCategory, SortOption } from '../types/recipe';

/** The search box, type, holiday and favorites filters and sort order, applied to the list. */
export function useRecipeFilters(recipes: Recipe[]) {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<'All' | RecipeCategory>('All');
  const [holiday, setHoliday] = useState<Holiday>();
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [sortBy, setSortBy] = useState<SortOption>('updated');

  const filteredRecipes = useMemo(
    () => filterAndSortRecipes(recipes, { search, category, holiday, favoritesOnly, sortBy }),
    [recipes, search, category, holiday, favoritesOnly, sortBy]
  );

  const favoriteCount = useMemo(() => countFavorites(recipes), [recipes]);

  // The chosen one stays a choice when no recipe has it any more, or it could not be undone.
  const holidays = useMemo(() => {
    const used = holidaysIn(recipes);
    return HOLIDAYS.filter((h) => h === holiday || used.includes(h));
  }, [recipes, holiday]);

  const clearFilters = () => {
    setSearch('');
    setCategory('All');
    setHoliday(undefined);
    setFavoritesOnly(false);
  };

  // A save ends long after the render its click came from, so it needs the filters as they are then.
  const latest = useRef({ search, category, holiday, favoritesOnly, sortBy });
  useEffect(() => {
    latest.current = { search, category, holiday, favoritesOnly, sortBy };
  });

  /**
   * For a recipe just added: clears the search and filters if they would hide it, as if it had not
   * been saved. Returns true if it cleared them, so the user can be told.
   */
  const showRecipe = (recipe: Recipe): boolean => {
    if (filterAndSortRecipes([recipe], latest.current).length > 0) return false;
    clearFilters();
    return true;
  };

  /** For the end of a session: the sort order goes back to the start too. */
  const resetFilters = () => {
    clearFilters();
    setSortBy('updated');
  };

  return {
    search,
    setSearch,
    category,
    setCategory,
    holiday,
    setHoliday,
    holidays,
    favoritesOnly,
    toggleFavoritesOnly: () => setFavoritesOnly((v) => !v),
    sortBy,
    setSortBy,
    filteredRecipes,
    favoriteCount,
    clearFilters,
    showRecipe,
    resetFilters,
  };
}
