import type { RecipeRefresh } from '../hooks/useRefreshRecipes';
import { RecipeSearchBar, type RecipeSearchBarProps } from './RecipeSearchBar';
import { RefreshRecipes } from './RefreshRecipes';

interface RecipeToolbarProps extends RecipeSearchBarProps {
  displayName: string;
  recipeCount: number;
  favoriteCount: number;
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
  countsKnown = true,
  refresh,
  ...searchBar
}: RecipeToolbarProps) {
  const counts =
    `${recipeCount} saved ${recipeCount === 1 ? 'recipe' : 'recipes'} · ` +
    `${favoriteCount} favorite${favoriteCount === 1 ? '' : 's'}`;

  return (
    <>
      <section className="hero-bar">
        <div>
          <h2 className="hero-title">{displayName}&apos;s kitchen notebook</h2>
          <div className="hero-counts">
            <p className="hero-subtitle">{countsKnown ? counts : "Your recipes haven't loaded yet"}</p>
            {/* A list that failed to load has its own Try again. */}
            {countsKnown && refresh && <RefreshRecipes {...refresh} />}
          </div>
        </div>
      </section>

      <RecipeSearchBar {...searchBar} />
    </>
  );
}
