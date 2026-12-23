import { Heart } from 'lucide-react';
import { RECIPE_CATEGORIES, type RecipeCategory, type SortOption } from '../types/recipe';
import { holidayOf, type Holiday } from '../utils/holidays';
import '../filterBar.css';

export interface RecipeFilterBarProps {
  category: 'All' | RecipeCategory;
  onCategoryChange: (category: 'All' | RecipeCategory) => void;
  /** The chosen holiday, which must be one of `holidays`. */
  holiday?: Holiday;
  /** The holidays to choose from. Without any, there is no drop-down for them. */
  holidays?: readonly Holiday[];
  onHolidayChange: (holiday: Holiday | undefined) => void;
  favoritesOnly: boolean;
  onToggleFavoritesOnly: () => void;
  sortBy: SortOption;
  onSortChange: (sortBy: SortOption) => void;
}

const filterClass = (isChosen: boolean) => `sort-select filter-select ${isChosen ? 'is-active' : ''}`;

/** The recipe type, holiday, favorites and sort order controls above the recipes. */
export function RecipeFilterBar({
  category,
  onCategoryChange,
  holiday,
  holidays = [],
  onHolidayChange,
  favoritesOnly,
  onToggleFavoritesOnly,
  sortBy,
  onSortChange,
}: RecipeFilterBarProps) {
  return (
    <section className="filter-bar" aria-label="Filter recipes">
      <select
        name="recipeType"
        className={filterClass(category !== 'All')}
        value={category}
        onChange={(e) => onCategoryChange(e.target.value as 'All' | RecipeCategory)}
        aria-label="Recipe type"
      >
        <option value="All">All types</option>
        {RECIPE_CATEGORIES.map((cat) => (
          <option key={cat} value={cat}>
            {cat}
          </option>
        ))}
      </select>

      {holidays.length > 0 && (
        <select
          name="holiday"
          className={filterClass(holiday !== undefined)}
          value={holiday?.tag ?? ''}
          onChange={(e) => onHolidayChange(holidayOf(e.target.value))}
          aria-label="Holiday"
        >
          <option value="">All holidays</option>
          {holidays.map(({ name, tag }) => (
            <option key={tag} value={tag}>
              {name}
            </option>
          ))}
        </select>
      )}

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
    </section>
  );
}
