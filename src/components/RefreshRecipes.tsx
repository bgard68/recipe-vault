import { RefreshCw } from 'lucide-react';
import type { RecipeRefresh } from '../hooks/useRefreshRecipes';
import '../refreshRecipes.css';
import { ignoreHeldEnter } from '../utils/ignoreHeldEnter';

/** The Refresh button beside the recipe count, and why the last refresh failed. */
export function RefreshRecipes({ refreshing, failure, refresh }: RecipeRefresh) {
  return (
    <>
      <button
        type="button"
        className="btn btn-ghost small refresh-recipes"
        // Not `disabled`, which would take the keyboard's focus off it: a press is ignored instead.
        aria-disabled={refreshing}
        aria-label={refreshing ? 'Refreshing recipes…' : 'Refresh recipes'}
        // Held down, Enter would read the whole list again as soon as each refresh ends.
        onKeyDown={ignoreHeldEnter}
        onClick={refresh}
      >
        <RefreshCw size={14} className={refreshing ? 'spin' : undefined} aria-hidden="true" />
        {refreshing ? 'Refreshing…' : 'Refresh'}
      </button>
      {/* Always in the page, or a screen reader may miss its text. The end is told by the toast. */}
      <span className="sr-only" role="status">
        {refreshing && 'Refreshing your recipes…'}
      </span>
      {failure && (
        <p className="form-error refresh-failure" role="alert">
          {failure}
        </p>
      )}
    </>
  );
}
