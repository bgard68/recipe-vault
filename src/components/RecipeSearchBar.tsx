import { ArrowDownUp, Search } from 'lucide-react';
import { useId } from 'react';
import '../searchBar.css';
import type { SortOption } from '../types/recipe';
import { nameAtEnd, withoutTyped } from '../utils/filterChoices';
import { ChipBox } from './ChipBox';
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
  const hintId = useId();

  const groups = filterGroups(props);
  const choices = groups.flatMap((group) => group.choices);
  const chosen = choices.filter((choice) => choice.chosen);

  const pick = (choice: FilterChoice) => {
    choice.toggle();
    onSearchChange(withoutChoice(search, choice));
  };

  /** Chooses the filter that is typed in full, if there is one. */
  const pickTyped = () => {
    const name = nameAtEnd(search, choices.map((c) => c.name));
    const choice = choices.find((c) => c.name === name);
    if (!choice) return false;
    if (!choice.chosen) choice.toggle();
    onSearchChange(withoutTyped(search, choice.name));
    return true;
  };

  return (
    <section className="search-bar" aria-label="Search and filter">
      <ChipBox
        chips={chosen.map((choice) => ({
          key: choice.name,
          name: choice.name,
          removeLabel: `Remove ${choice.name} filter`,
          remove: choice.toggle,
        }))}
        text={search}
        onTextChange={(value) => onSearchChange(value)}
        groups={offeredGroups(search, groups)}
        onPick={pick}
        onEnter={pickTyped}
        labels={{ box: 'Search and filters', panel: 'Filter recipes', clear: 'Clear search' }}
        icon={<Search size={18} className="search-icon" aria-hidden="true" />}
        field={{
          name: 'search',
          type: 'search',
          placeholder: chosen.length > 0 ? '' : 'Search recipes or #tags',
          'aria-label': 'Search recipes',
          'aria-describedby': hintId,
        }}
      >
        <span id={hintId} className="sr-only">
          Filters by type, favorites, tag and holiday follow this field.
        </span>
      </ChipBox>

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
