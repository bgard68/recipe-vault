import { X } from 'lucide-react';
import type { ComponentProps, KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useSearchPanel } from '../hooks/useSearchPanel';
import '../searchBar.css';
import { FilterPanel } from './FilterPanel';
import type { FilterChoice, FilterGroup } from './searchChoices';

/** Something chosen, shown in the box. Pressing it takes it out. */
export interface Chip {
  key: string;
  name: string;
  removeLabel: string;
  remove: () => void;
}

interface ChipBoxProps {
  chips: Chip[];
  text: string;
  /** `isComposing` while a keyboard is still putting a word together, such as a Japanese one. */
  onTextChange: (text: string, isComposing: boolean) => void;
  /** What the text offers, without empty groups. Without any there is no panel. */
  groups: FilterGroup[];
  onPick: (choice: FilterChoice) => void;
  /** Enter in the text field. Returns whether it was used, which closes the panel. */
  onEnter: (e: KeyboardEvent<HTMLInputElement>) => boolean;
  /** The names of the box, of the panel under it and of the button that empties the field. */
  labels: { box: string; panel: string; clear: string };
  /** An icon before the chips. */
  icon?: ReactNode;
  /** What is particular to this text field. */
  field: Omit<ComponentProps<'input'>, 'ref' | 'className' | 'value' | 'onChange' | 'onFocus' | 'onKeyDown'>;
  /** Between the box and its panel: hints and messages. */
  children?: ReactNode;
}

/**
 * A box that holds what is chosen as chips, with a text field after them, and under it a panel of
 * choices that match the text. The search bar and the recipe form's tags are both this box.
 */
export function ChipBox({ chips, text, onTextChange, groups, onPick, onEnter, labels, icon, field, children }: ChipBoxProps) {
  const { open, rootRef, boxRef, fieldRef, panelRef, openPanel, closePanel, closeToBox, onBlur } = useSearchPanel();
  const showPanel = open && groups.length > 0;

  const pick = (choice: FilterChoice) => {
    closeToBox();
    onPick(choice);
  };

  const remove = (chip: Chip) => {
    closeToBox();
    chip.remove();
  };

  const clearText = () => {
    onTextChange('', false);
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

  const onFieldKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // Enter then ends a word of a keyboard that composes them, such as a Japanese one.
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter' && onEnter(e)) closePanel();
    if (e.key === 'ArrowDown' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      e.preventDefault();
      // Drawn before the focus can go there.
      flushSync(openPanel);
      panelRef.current?.querySelector('button')?.focus();
    }
    // Not while it is held down, or emptying the field would go on to the chips.
    if (e.key === 'Backspace' && text === '' && !e.repeat) chips[chips.length - 1]?.remove();
  };

  return (
    <div className="search-and-panel" ref={rootRef} onBlur={onBlur} onKeyDown={onKeyDown}>
      {/* Looks like the text field; the real one in it has no outline of its own. */}
      <div className="search-input" role="group" aria-label={labels.box} tabIndex={-1} ref={boxRef} onClick={onBoxClick}>
        {icon}
        {chips.map((chip) => (
          <button
            key={chip.key}
            type="button"
            className="search-chip"
            aria-label={chip.removeLabel}
            onClick={() => remove(chip)}
          >
            <span className="choice-name">{chip.name}</span>
            <X size={13} aria-hidden="true" />
          </button>
        ))}
        {/* One item of the row, so that the clear button never wraps away from the text. */}
        <div className={`search-text ${text ? 'has-text' : ''}`}>
          <input
            {...field}
            ref={fieldRef}
            className="search-field"
            value={text}
            onFocus={openPanel}
            onChange={(e) => {
              onTextChange(e.target.value, (e.nativeEvent as InputEvent).isComposing);
              if (e.target.value) openPanel();
            }}
            onKeyDown={onFieldKeyDown}
            autoComplete="off"
          />
          {text && (
            <button type="button" className="search-clear" onClick={clearText} aria-label={labels.clear}>
              <X size={15} />
            </button>
          )}
        </div>
      </div>
      {children}
      {showPanel && (
        <FilterPanel
          ref={panelRef}
          label={labels.panel}
          groups={groups}
          search={text}
          onPick={pick}
          onLeave={() => fieldRef.current?.focus()}
        />
      )}
    </div>
  );
}
