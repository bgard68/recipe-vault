import { ArrowDownUp, Search, X } from 'lucide-react';
import { useId, type KeyboardEvent, type MouseEvent } from 'react';
import { useSearchPanel } from '../hooks/useSearchPanel';
import '../searchBar.css';
import { RECIPE_CATEGORIES, type RecipeCategory, type SortOption } from '../types/recipe';
import { matchingNames, nameAtEnd, withoutTyped } from '../utils/filterChoices';
import type { Holiday } from '../utils/holidays';
import { FilterPanel, type FilterChoice, type FilterGroup } from './FilterPanel';

export interface RecipeSearchBarProps {
  search: string;
  onSearchChange: (value: string) => void;
  category: 'All' | RecipeCategory;
  onCategoryChange: (category: 'All' | RecipeCategory) => void;
  /** The chosen holiday, which must be one of `holidays`. */
  holiday?: Holiday;
  /** The holidays to choose from. Without any, there is no group for them. */
  holidays?: readonly Holiday[];
  onHolidayChange: (holiday: Holiday | undefined) => void;
  favoritesOnly: boolean;
  onToggleFavoritesOnly: () => void;
  sortBy: SortOption;
  onSortChange: (sortBy: SortOption) => void;
}

/** Every filter there is, chosen or not. One type and one holiday at a time. */
function filterGroups(props: RecipeSearchBarProps): FilterGroup[] {
  const { category, onCategoryChange, holiday, holidays = [], onHolidayChange, favoritesOnly, onToggleFavoritesOnly } = props;
  return [
    {
      name: 'Type',
      choices: RECIPE_CATEGORIES.map((name) => {
        const chosen = name === category;
        return { name, chosen, toggle: () => onCategoryChange(chosen ? 'All' : name) };
      }),
    },
    { name: 'Show', choices: [{ name: 'Favorites', chosen: favoritesOnly, toggle: onToggleFavoritesOnly }] },
    // Last, as there can be many.
    {
      name: 'Holiday',
      choices: holidays.map((h) => {
        const chosen = h === holiday;
        return { name: h.name, chosen, toggle: () => onHolidayChange(chosen ? undefined : h) };
      }),
    },
  ];
}

/**
 * The search box, which holds the chosen filters too, with the filters to choose from under it while it
 * is in use, and the sort order beside it.
 */
export function RecipeSearchBar(props: RecipeSearchBarProps) {
  const { search, onSearchChange, sortBy, onSortChange } = props;
  const { open, rootRef, boxRef, fieldRef, openPanel, closePanel, closeToBox, onBlur } = useSearchPanel();
  const hintId = useId();

  const groups = filterGroups(props);
  const choices = groups.flatMap((group) => group.choices);
  const chosen = choices.filter((choice) => choice.chosen);
  const names = choices.map((choice) => choice.name);
  const offered = matchingNames(search, names);
  const offeredGroups = groups
    .map((group) => ({ ...group, choices: group.choices.filter(({ name }) => offered.includes(name)) }))
    .filter((group) => group.choices.length > 0);
  const showPanel = open && offeredGroups.length > 0;

  const pick = (choice: FilterChoice) => {
    closeToBox();
    choice.toggle();
    onSearchChange(withoutTyped(search, choice.name));
  };

  const remove = (choice: FilterChoice) => {
    closeToBox();
    choice.toggle();
  };

  const clearSearch = () => {
    onSearchChange('');
    // The clear button, which has focus, goes away with the text.
    fieldRef.current?.focus();
  };

  const onBoxClick = (e: MouseEvent<HTMLElement>) => {
    if (e.target instanceof Element && e.target.closest('button')) return;
    fieldRef.current?.focus();
    openPanel();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    if (showPanel) {
      // Browsers empty a search field on Escape. This one only closes the panel.
      e.preventDefault();
      fieldRef.current?.focus();
    }
    closePanel();
  };

  const onFieldKeyDown = (e: KeyboardEvent) => {
    // Enter then ends a word of a keyboard that composes them, such as a Japanese one.
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter') {
      const name = nameAtEnd(search, names);
      const choice = choices.find((c) => c.name === name);
      if (!choice) return;
      if (!choice.chosen) choice.toggle();
      onSearchChange(withoutTyped(search, choice.name));
      closePanel();
    }
    // Not while it is held down, or emptying the field would go on to the filters.
    if (e.key === 'Backspace' && search === '' && !e.repeat) chosen[chosen.length - 1]?.toggle();
  };

  return (
    <section className="search-bar" aria-label="Search and filter">
      <div className="search-and-panel" ref={rootRef} onBlur={onBlur} onKeyDown={onKeyDown}>
        {/* Looks like the text field; the real one in it has no outline of its own. */}
        <div className="search-input" role="group" aria-label="Search and filters" tabIndex={-1} ref={boxRef} onClick={onBoxClick}>
          <Search size={18} className="search-icon" aria-hidden="true" />
          {chosen.map((choice) => (
            <button
              key={choice.name}
              type="button"
              className="search-chip"
              aria-label={`Remove ${choice.name} filter`}
              onClick={() => remove(choice)}
            >
              {choice.name}
              <X size={13} aria-hidden="true" />
            </button>
          ))}
          {/* One item of the row, so that the clear button never wraps away from the text. */}
          <div className={`search-text ${search ? 'has-text' : ''}`}>
            <input
              ref={fieldRef}
              name="search"
              type="search"
              className="search-field"
              placeholder={chosen.length > 0 ? '' : 'Search or filter recipes'}
              value={search}
              onFocus={openPanel}
              onChange={(e) => {
                onSearchChange(e.target.value);
                if (e.target.value) openPanel();
              }}
              onKeyDown={onFieldKeyDown}
              autoComplete="off"
              aria-label="Search recipes"
              aria-describedby={hintId}
            />
            {search && (
              <button type="button" className="search-clear" onClick={clearSearch} aria-label="Clear search">
                <X size={15} />
              </button>
            )}
          </div>
        </div>
        <span id={hintId} className="sr-only">
          Filters by type, favorites and holiday follow this field.
        </span>
        {showPanel && <FilterPanel groups={offeredGroups} onPick={pick} />}
      </div>

      <div className={`sort-order ${sortBy === 'updated' ? '' : 'is-changed'}`}>
        <ArrowDownUp size={18} aria-hidden="true" />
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
  );
}
