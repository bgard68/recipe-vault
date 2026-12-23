import { Search, X } from 'lucide-react';
import { useRef } from 'react';
import type { RecipeRefresh } from '../hooks/useRefreshRecipes';
import { RecipeFilterBar, type RecipeFilterBarProps } from './RecipeFilterBar';
import { RefreshRecipes } from './RefreshRecipes';

interface RecipeToolbarProps extends RecipeFilterBarProps {
  displayName: string;
  recipeCount: number;
  favoriteCount: number;
  /** False while the list loads and after it failed to: the two counts are then not the user's. */
  countsKnown?: boolean;
  /** Reading the list again, for what other devices changed. */
  refresh?: RecipeRefresh;
  search: string;
  onSearchChange: (value: string) => void;
}

/** The hero line with the counts and search box, and the filter bar under it. */
export function RecipeToolbar({
  displayName,
  recipeCount,
  favoriteCount,
  countsKnown = true,
  refresh,
  search,
  onSearchChange,
  ...filterBar
}: RecipeToolbarProps) {
  const searchRef = useRef<HTMLInputElement>(null);
  const counts =
    `${recipeCount} saved ${recipeCount === 1 ? 'recipe' : 'recipes'} · ` +
    `${favoriteCount} favorite${favoriteCount === 1 ? '' : 's'}`;

  const clearSearch = () => {
    onSearchChange('');
    // The clear button, which has focus, goes away with the text.
    searchRef.current?.focus();
  };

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

        <div className="search-wrap">
          <Search size={18} className="search-icon" />
          <input
            ref={searchRef}
            name="search"
            type="search"
            className="search-input"
            placeholder="Recipe, ingredient or #tag"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            aria-label="Search recipes"
          />
          {search && (
            <button type="button" className="search-clear" onClick={clearSearch} aria-label="Clear search">
              <X size={15} />
            </button>
          )}
        </div>
      </section>

      <RecipeFilterBar {...filterBar} />
    </>
  );
}
