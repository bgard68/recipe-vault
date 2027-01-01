import { toolbarFilters, type useRecipeFilters } from '../hooks/useRecipeFilters';
import type { useRecipes } from '../hooks/useRecipes';
import type { RecipeRefresh } from '../hooks/useRefreshRecipes';
import type { AuthSessionState, Recipe } from '../types/recipe';
import { RecipeGrid } from './RecipeGrid';
import { RecipeToolbar } from './RecipeToolbar';

interface RecipesViewProps {
  session: AuthSessionState;
  list: Pick<ReturnType<typeof useRecipes>, 'recipes' | 'loading' | 'loadError' | 'fetchUserRecipes'>;
  /** False while the list loads and after it failed to. */
  recipesReady: boolean;
  /** Kept by the app, so that they are still set when the user comes back from another view. */
  filters: ReturnType<typeof useRecipeFilters>;
  refresh: RecipeRefresh;
  /** Only with an account. */
  onRecentlyDeleted?: () => void;
  /** See RecipeGrid. */
  writesInFlight: boolean;
  onAddFirst: () => void;
  onOpen: (recipe: Recipe) => void;
  onToggleFavorite: (recipe: Recipe) => void;
}

/** The view "Recipes": the counts and the search over the recipes that match, or why there are none. */
export function RecipesView({
  session,
  list,
  recipesReady,
  filters,
  refresh,
  onRecentlyDeleted,
  writesInFlight,
  onAddFirst,
  onOpen,
  onToggleFavorite,
}: RecipesViewProps) {
  return (
    <>
      <RecipeToolbar
        displayName={session.displayName}
        recipeCount={list.recipes.length}
        countsKnown={recipesReady}
        refresh={refresh}
        recentlyDeleted={onRecentlyDeleted && { open: onRecentlyDeleted, disabled: list.loading }}
        {...toolbarFilters(filters)}
      />

      <RecipeGrid
        loading={list.loading}
        loadError={list.loadError}
        recipes={filters.filteredRecipes}
        totalCount={list.recipes.length}
        writesInFlight={writesInFlight}
        onRetry={() => void list.fetchUserRecipes(session.storage)}
        onAddFirst={onAddFirst}
        onClearFilters={filters.clearFilters}
        onOpen={onOpen}
        onToggleFavorite={onToggleFavorite}
      />
    </>
  );
}
