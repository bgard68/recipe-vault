import { ChefHat, Plus, RotateCcw } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { RecipeCard } from './RecipeCard';
import type { Recipe } from '../types/recipe';

interface RecipeGridProps {
  loading: boolean;
  loadError: string | null;
  /** The recipes to show, already filtered and sorted. */
  recipes: Recipe[];
  /** How many recipes the user has before filtering, to tell "none yet" from "none match". */
  totalCount: number;
  /**
   * A save, import or restore started after the failed load is still running. "Try again" waits
   * for it: a load that read the list before it was saved would take its recipes off the screen.
   */
  writesInFlight: boolean;
  onRetry: () => void;
  onAddFirst: () => void;
  onClearFilters: () => void;
  onOpen: (recipe: Recipe) => void;
  onToggleFavorite: (recipe: Recipe) => void;
}

/** The recipe cards, or the loading, load-error or empty state in their place. */
export function RecipeGrid({
  loading,
  loadError,
  recipes,
  totalCount,
  writesInFlight,
  onRetry,
  onAddFirst,
  onClearFilters,
  onOpen,
  onToggleFavorite,
}: RecipeGridProps) {
  // The recipes take the place of the Clear Filters button, so they get the focus it had.
  const listRef = useRef<HTMLElement>(null);
  const filtersCleared = useRef(false);
  useEffect(() => {
    if (!filtersCleared.current) return;
    filtersCleared.current = false;
    listRef.current?.focus({ preventScroll: true });
  }, [recipes]);
  const clearFilters = () => {
    filtersCleared.current = true;
    onClearFilters();
  };

  if (loading) {
    return (
      <div className="recipe-grid">
        {[1, 2, 3, 4].map((n) => (
          <div key={n} className="skeleton-card" />
        ))}
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="empty-state" role="alert">
        <ChefHat size={40} />
        <h3>Couldn't load your recipes</h3>
        <p>{loadError}</p>
        <button type="button" className="btn btn-primary" onClick={onRetry} disabled={writesInFlight}>
          <RotateCcw size={16} /> Try again
        </button>
      </div>
    );
  }

  if (recipes.length === 0) {
    return (
      <div className="empty-state">
        <ChefHat size={40} />
        <h3>{totalCount === 0 ? 'No recipes yet' : 'No recipes found'}</h3>
        <p>
          {totalCount === 0
            ? 'Your notebook is empty. Type in your first recipe, or paste one from a website or a note. You can also import a backup or restore the sample recipes from the top of the page (on a phone, under More).'
            : 'Try adjusting your search or clearing your active filters.'}
        </p>
        {totalCount === 0 ? (
          <button type="button" className="btn btn-primary" onClick={onAddFirst}>
            <Plus size={16} /> Add First Recipe
          </button>
        ) : (
          <button type="button" className="btn btn-secondary" onClick={clearFilters}>
            Clear Filters
          </button>
        )}
      </div>
    );
  }

  return (
    <section ref={listRef} className="recipe-grid" aria-label="Recipes" tabIndex={-1}>
      {recipes.map((recipe) => (
        <RecipeCard
          key={recipe.id}
          recipe={recipe}
          onOpen={onOpen}
          onToggleFavorite={onToggleFavorite}
        />
      ))}
    </section>
  );
}
