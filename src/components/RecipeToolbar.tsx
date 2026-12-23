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
}

/** The hero line with the counts, and the search bar under it. */
export function RecipeToolbar({
  displayName,
  recipeCount,
  favoriteCount,
  matches,
  countsKnown = true,
  refresh,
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
          </div>
        </div>
      </section>

      <RecipeSearchBar {...searchBar} />
    </>
  );
}
