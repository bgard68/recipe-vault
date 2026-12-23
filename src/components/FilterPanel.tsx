import { useId } from 'react';

/** One filter of the search box. */
export interface FilterChoice {
  name: string;
  chosen: boolean;
  /** Chooses it, or undoes that. */
  toggle: () => void;
}

export interface FilterGroup {
  name: string;
  choices: FilterChoice[];
}

function Group({ name, choices, onPick }: FilterGroup & Pick<FilterPanelProps, 'onPick'>) {
  const labelId = useId();
  return (
    <div className="filter-group" role="group" aria-labelledby={labelId}>
      <span id={labelId}>{name}</span>
      <div className="filter-choices">
        {choices.map((choice) => (
          <button
            key={choice.name}
            type="button"
            className="filter-pill"
            aria-pressed={choice.chosen}
            onClick={() => onPick(choice)}
          >
            {choice.name}
          </button>
        ))}
      </div>
    </div>
  );
}

interface FilterPanelProps {
  /** A group without choices is left out by the caller. */
  groups: FilterGroup[];
  onPick: (choice: FilterChoice) => void;
}

/** The filters to choose from, under the search box. */
export function FilterPanel({ groups, onPick }: FilterPanelProps) {
  return (
    // Focusable, so that a press beside the buttons leaves focus here, where Escape is heard.
    <div className="filter-panel" role="group" aria-label="Filter recipes" tabIndex={-1}>
      {groups.map((group) => (
        <Group key={group.name} {...group} onPick={onPick} />
      ))}
    </div>
  );
}
