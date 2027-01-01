import type { RecipeRefresh } from '../hooks/useRefreshRecipes';
import { RecipeCounts, type RecipeCountsProps } from './RecipeCounts';
import { RecipeSearchBar, type RecipeSearchBarProps } from './RecipeSearchBar';
import { RefreshRecipes } from './RefreshRecipes';

interface RecipeToolbarProps extends RecipeSearchBarProps, RecipeCountsProps {
  displayName: string;
  /** False while the list loads and after it failed to: the two counts are then not the user's. */
  countsKnown?: boolean;
  /** Reading the list again, for what other devices changed. */
  refresh?: RecipeRefresh;
  /**
   * The window Recently deleted, also when the list failed to load. It waits while the list loads: a load
   * that began before a recipe is put back would take it off the screen again.
   */
  recentlyDeleted?: { open: () => void; disabled: boolean };
}

/** The hero line with the counts, and the search bar under it. */
export function RecipeToolbar({
  displayName,
  recipeCount,
  favoriteCount,
  matches,
  countsKnown = true,
  refresh,
  recentlyDeleted,
  ...searchBar
}: RecipeToolbarProps) {
  return (
    <>
      <section className="hero-bar">
        <div>
          <h2 className="hero-title">{displayName}&apos;s kitchen notebook</h2>
          <div className="hero-counts">
            {countsKnown ? (
              <RecipeCounts recipeCount={recipeCount} favoriteCount={favoriteCount} matches={matches} />
            ) : (
              <p className="hero-subtitle">Your recipes haven't loaded yet</p>
            )}
            {/* A list that failed to load has its own Try again. */}
            {countsKnown && refresh && <RefreshRecipes {...refresh} />}
            {/* On a phone it is in the header's menu. */}
            {recentlyDeleted && (
              <button
                type="button"
                className="btn btn-ghost small wide-only open-recently-deleted"
                disabled={recentlyDeleted.disabled}
                onClick={recentlyDeleted.open}
              >
                Recently deleted
              </button>
            )}
          </div>
        </div>
      </section>

      <RecipeSearchBar {...searchBar} />
    </>
  );
}
