import { Heart, Search, X } from 'lucide-react';
import { RECIPE_CATEGORIES, type RecipeCategory, type SortOption } from '../types/recipe';

interface RecipeToolbarProps {
  displayName: string;
  recipeCount: number;
  favoriteCount: number;
  search: string;
  onSearchChange: (value: string) => void;
  category: 'All' | RecipeCategory;
  onCategoryChange: (category: 'All' | RecipeCategory) => void;
  favoritesOnly: boolean;
  onToggleFavoritesOnly: () => void;
  sortBy: SortOption;
  onSortChange: (sortBy: SortOption) => void;
}

/** The hero line with the counts and search box, and the category, favorites and sort bar. */
export function RecipeToolbar({
  displayName,
  recipeCount,
  favoriteCount,
  search,
  onSearchChange,
  category,
  onCategoryChange,
  favoritesOnly,
  onToggleFavoritesOnly,
  sortBy,
  onSortChange,
}: RecipeToolbarProps) {
  return (
    <>
      <section className="hero-bar">
        <div>
          <h2 className="hero-title">{displayName}&apos;s kitchen notebook</h2>
          <p className="hero-subtitle">
            {recipeCount} saved {recipeCount === 1 ? 'recipe' : 'recipes'} ·{' '}
            {favoriteCount} favorite{favoriteCount === 1 ? '' : 's'}
          </p>
        </div>

        <div className="search-wrap">
          <Search size={18} className="search-icon" />
          <input
            name="search"
            type="search"
            className="search-input"
            placeholder="Search recipes, ingredients, or #tags..."
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            aria-label="Search recipes"
          />
          {search && (
            <button
              type="button"
              className="search-clear"
              onClick={() => onSearchChange('')}
              aria-label="Clear search"
            >
              <X size={15} />
            </button>
          )}
        </div>
      </section>

      <section className="filter-bar" aria-label="Filter recipes">
        <div className="pill-scroll">
          <button
            type="button"
            className={`filter-pill ${category === 'All' ? 'is-active' : ''}`}
            aria-pressed={category === 'All'}
            onClick={() => onCategoryChange('All')}
          >
            All
          </button>
          {RECIPE_CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              className={`filter-pill ${category === cat ? 'is-active' : ''}`}
              aria-pressed={category === cat}
              onClick={() => onCategoryChange(cat)}
            >
              {cat}
            </button>
          ))}
        </div>

        <div className="filter-right">
          <button
            type="button"
            className={`filter-pill fav-toggle ${favoritesOnly ? 'is-active' : ''}`}
            aria-pressed={favoritesOnly}
            onClick={onToggleFavoritesOnly}
          >
            <Heart size={14} fill={favoritesOnly ? 'currentColor' : 'none'} />
            Favorites
          </button>

          <select
            name="sortBy"
            className="sort-select"
            value={sortBy}
            onChange={(e) => onSortChange(e.target.value as SortOption)}
            aria-label="Sort recipes"
          >
            <option value="updated">Recently Updated</option>
            <option value="title">Title (A–Z)</option>
            <option value="quickest">Quickest First</option>
            <option value="rating">Highest Rated</option>
          </select>
        </div>
      </section>
    </>
  );
}
