import { useEffect, useMemo, useRef, useState } from 'react';
import { HOLIDAYS, holidayOf, holidaysIn, type Holiday } from '../utils/holidays';
import { countFavorites, filterAndSortRecipes, findRecipes, tagKey, type RecipeFilters } from '../utils/recipeFilters';
import { fold } from '../utils/searchText';
import { tagsIn, toggledTag } from '../utils/tagChoices';
import type { Recipe, RecipeCategory, SortOption } from '../types/recipe';

const NO_FILTERS = {
  search: '',
  category: 'All',
  holiday: undefined,
  favoritesOnly: false,
  quickOnly: false,
  easyOnly: false,
  tags: [],
  sortBy: 'updated',
} satisfies RecipeFilters;

/** The search box, the filters in it and the sort order, applied to the list. */
export function useRecipeFilters(recipes: Recipe[]) {
  const [filters, setFilters] = useState<Required<Omit<RecipeFilters, 'holiday'>> & { holiday?: Holiday }>(NO_FILTERS);
  const { search, category, holiday, favoritesOnly, quickOnly, easyOnly, tags: chosenTags, sortBy } = filters;

  const found = useMemo(() => findRecipes(recipes, filters), [recipes, filters]);
  const favoriteCount = useMemo(() => countFavorites(recipes), [recipes]);

  // The chosen one stays a choice when no recipe has it any more, or it could not be undone.
  const holidays = useMemo(() => {
    const used = holidaysIn(recipes);
    return HOLIDAYS.filter((h) => h === holiday || used.includes(h));
  }, [recipes, holiday]);
  const tags = useMemo(() => tagsIn(recipes), [recipes]);

  const isFiltered =
    search.trim() !== '' || category !== 'All' || !!holiday || favoritesOnly || quickOnly || easyOnly || chosenTags.length > 0;

  const clearFilters = () => setFilters((f) => ({ ...NO_FILTERS, sortBy: f.sortBy }));

  // A save ends long after the render its click came from, so it needs the filters as they are then.
  const latest = useRef(filters);
  useEffect(() => {
    latest.current = filters;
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

  /**
   * Only the recipes with this tag of a recipe: every other filter and the search are cleared, and the
   * sort order stays. Returns the name it is shown under.
   */
  const showTag = (tag: string): string => {
    const ofHoliday = holidayOf(tag);
    // As the tag filters have it, or one would be chosen there that is not in their list.
    const label = tags.find((name) => fold(name) === tagKey(tag)) ?? tagKey(tag);
    const only = ofHoliday ? { holiday: ofHoliday } : { tags: [label] };
    setFilters((f) => ({ ...NO_FILTERS, sortBy: f.sortBy, ...only }));
    return ofHoliday?.name ?? label;
  };

  return {
    search,
    setSearch: (value: string) => setFilters((f) => ({ ...f, search: value })),
    category,
    setCategory: (value: 'All' | RecipeCategory) => setFilters((f) => ({ ...f, category: value })),
    holiday,
    setHoliday: (value: Holiday | undefined) => setFilters((f) => ({ ...f, holiday: value })),
    holidays,
    tags,
    chosenTags,
    toggleTag: (tag: string) => setFilters((f) => ({ ...f, tags: toggledTag(f.tags, tag) })),
    favoritesOnly,
    toggleFavoritesOnly: () => setFilters((f) => ({ ...f, favoritesOnly: !f.favoritesOnly })),
    quickOnly,
    toggleQuickOnly: () => setFilters((f) => ({ ...f, quickOnly: !f.quickOnly })),
    easyOnly,
    toggleEasyOnly: () => setFilters((f) => ({ ...f, easyOnly: !f.easyOnly })),
    sortBy,
    setSortBy: (value: SortOption) => setFilters((f) => ({ ...f, sortBy: value })),
    filteredRecipes: found.recipes,
    /** What the search and filters found; undefined without any. */
    matches: isFiltered ? { count: found.recipes.length, areClose: found.areClose } : undefined,
    favoriteCount,
    clearFilters,
    showRecipe,
    showTag,
    /** For the end of a session: the sort order goes back to the start too. */
    resetFilters: () => setFilters(NO_FILTERS),
  };
}

/** What the toolbar over the recipes needs of them. */
export const toolbarFilters = (filters: ReturnType<typeof useRecipeFilters>) => ({
  favoriteCount: filters.favoriteCount,
  matches: filters.matches,
  search: filters.search,
  onSearchChange: filters.setSearch,
  category: filters.category,
  onCategoryChange: filters.setCategory,
  holiday: filters.holiday,
  holidays: filters.holidays,
  onHolidayChange: filters.setHoliday,
  tags: filters.tags,
  chosenTags: filters.chosenTags,
  onToggleTag: filters.toggleTag,
  favoritesOnly: filters.favoritesOnly,
  onToggleFavoritesOnly: filters.toggleFavoritesOnly,
  quickOnly: filters.quickOnly,
  onToggleQuickOnly: filters.toggleQuickOnly,
  easyOnly: filters.easyOnly,
  onToggleEasyOnly: filters.toggleEasyOnly,
  sortBy: filters.sortBy,
  onSortChange: filters.setSortBy,
});
