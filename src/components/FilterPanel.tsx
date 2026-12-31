import { useId, type KeyboardEvent, type Ref } from 'react';
import { typedParts, type FilterChoice, type FilterGroup } from './searchChoices';

interface FilterPanelProps {
  ref: Ref<HTMLDivElement>;
  label: string;
  /** Without the empty ones. */
  groups: FilterGroup[];
  /** What is typed in the search box, to tell which part of a name is new. */
  search: string;
  onPick: (choice: FilterChoice) => void;
  /** The arrow keys went up out of the panel. */
  onLeave: () => void;
}

function Group({ name, choices, search, onPick }: FilterGroup & Pick<FilterPanelProps, 'search' | 'onPick'>) {
  const labelId = useId();
  return (
    <div className="filter-group" role="group" aria-labelledby={labelId}>
      <span id={labelId}>{name}</span>
      <div className={`filter-choices ${name === 'Tags' ? 'has-tags' : ''}`}>
        {choices.map((choice) => {
          const [typed, rest] = typedParts(search, choice);
          return (
            // The label keeps the name one word where its two parts would be read as two.
            <button
              key={choice.name}
              type="button"
              className="filter-pill"
              aria-label={choice.name}
              aria-pressed={choice.chosen}
              onClick={() => onPick(choice)}
            >
              <span className="choice-name">
                {typed}
                {rest && <b>{rest}</b>}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Focuses the first of these buttons that is shown: a phone hides the last tags. */
function focusFirstShown(buttons: HTMLButtonElement[]) {
  buttons.find((button) => {
    button.focus();
    return document.activeElement === button;
  });
}

/** Left and right go along the choices, down and up to the next and the previous group. */
function moveFocus(panel: HTMLElement, key: string, onLeave: () => void) {
  const buttons = [...panel.querySelectorAll('button')];
  const at = buttons.findIndex((button) => button === document.activeElement);
  if (key === 'ArrowRight') return focusFirstShown(buttons.slice(at + 1));
  if (key === 'ArrowLeft') return focusFirstShown(buttons.slice(0, Math.max(at, 0)).reverse());
  const groups = [...panel.querySelectorAll('.filter-group')];
  const next = groups.findIndex((group) => group.contains(document.activeElement)) + (key === 'ArrowDown' ? 1 : -1);
  if (next < 0) return onLeave();
  focusFirstShown([...(groups[next]?.querySelectorAll('button') ?? [])]);
}

/** The filters or tags to choose from, under their box. */
export function FilterPanel({ ref, label, groups, search, onPick, onLeave }: FilterPanelProps) {
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    // With another key they are the browser's: Alt and left goes back a page.
    if (!e.key.startsWith('Arrow') || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    // The page would scroll.
    e.preventDefault();
    moveFocus(e.currentTarget, e.key, onLeave);
  };
  return (
    // Focusable, so that a press beside the buttons leaves focus here, where Escape is heard.
    <div className="filter-panel" role="group" aria-label={label} tabIndex={-1} ref={ref} onKeyDown={onKeyDown}>
      {groups.map((group) => (
        <Group key={group.name} {...group} search={search} onPick={onPick} />
      ))}
    </div>
  );
}
