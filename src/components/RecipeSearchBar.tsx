import { ArrowDownUp, Search, X } from 'lucide-react';
import { useId, type KeyboardEvent, type MouseEvent } from 'react';
import { flushSync } from 'react-dom';
import { useSearchPanel } from '../hooks/useSearchPanel';
import '../searchBar.css';
import type { SortOption } from '../types/recipe';
import { nameAtEnd, withoutTyped } from '../utils/filterChoices';
import { FilterPanel } from './FilterPanel';
import { filterGroups, offeredGroups, withoutChoice, type FilterChoice, type SearchFilters } from './searchChoices';

export interface RecipeSearchBarProps extends SearchFilters {
  search: string;
  onSearchChange: (value: string) => void;
  sortBy: SortOption;
  onSortChange: (sortBy: SortOption) => void;
}

/**
 * The search box, which holds the chosen filters too, with the filters to choose from under it while it
 * is in use, and the sort order beside it.
 */
export function RecipeSearchBar(props: RecipeSearchBarProps) {
  const { search, onSearchChange, sortBy, onSortChange } = props;
  const { open, rootRef, boxRef, fieldRef, panelRef, openPanel, closePanel, closeToBox, onBlur } = useSearchPanel();
  const hintId = useId();

  const groups = filterGroups(props);
  const choices = groups.flatMap((group) => group.choices);
  const chosen = choices.filter((choice) => choice.chosen);
  const offered = offeredGroups(search, groups);
  const showPanel = open && offered.length > 0;

  const pick = (choice: FilterChoice) => {
    closeToBox();
    choice.toggle();
    onSearchChange(withoutChoice(search, choice));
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
      const name = nameAtEnd(search, choices.map((c) => c.name));
      const choice = choices.find((c) => c.name === name);
      if (!choice) return;
      if (!choice.chosen) choice.toggle();
      onSearchChange(withoutTyped(search, choice.name));
      closePanel();
    }
    if (e.key === 'ArrowDown' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      e.preventDefault();
      // Drawn before the focus can go there.
      flushSync(openPanel);
      panelRef.current?.querySelector('button')?.focus();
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
              <span className="choice-name">{choice.name}</span>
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
              placeholder={chosen.length > 0 ? '' : 'Search recipes or #tags'}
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
          Filters by type, favorites, tag and holiday follow this field.
        </span>
        {showPanel && (
          <FilterPanel ref={panelRef} groups={offered} search={search} onPick={pick} onLeave={() => fieldRef.current?.focus()} />
        )}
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
