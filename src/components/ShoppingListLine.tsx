import { Pencil, Trash2 } from 'lucide-react';
import { useId, useLayoutEffect, useRef } from 'react';
import type { LineNews, ShownRow } from '../utils/openEdits';
import type { ItemFields } from '../utils/shoppingList';
import { itemText, shownItem } from '../utils/shoppingText';
import { ShoppingListEditForm } from './ShoppingListEditForm';

interface ShoppingListLineProps {
  /** Its key lets the list find this line's checkbox to move focus to it. */
  row: ShownRow;
  /** What another device did to the line while its form is open. */
  news: LineNews | null;
  onCheck: (checked: boolean) => void;
  /** Whether the form is open is the list's to know: it keeps the line in its place meanwhile. */
  onOpen: () => void;
  onCancel: () => void;
  onSave: (changes: Partial<ItemFields>) => void;
  onDelete: () => void;
}

/** One line: a wide area to check it off, and buttons to edit and delete it. */
export function ShoppingListLine({ row, news, onCheck, onOpen, onCancel, onSave, onDelete }: ShoppingListLineProps) {
  const { item, open: editing } = row;
  const wasEditing = useRef(false);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const htmlId = useId();
  const name = itemText(item);
  const shown = shownItem(item);
  const measure = [shown.amount, shown.unit].filter(Boolean).join(' ');

  // The form took focus with it when it closed.
  useLayoutEffect(() => {
    if (wasEditing.current && !editing) editButtonRef.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  if (editing) {
    return (
      <li className="shopping-line">
        <ShoppingListEditForm item={item} news={news} onCancel={onCancel} onSave={onSave} />
      </li>
    );
  }

  return (
    <li className={`shopping-line ${item.checked ? 'is-checked' : ''}`}>
      <label className="shopping-check">
        <input
          name="shoppingItemDone"
          type="checkbox"
          data-line={row.key}
          checked={item.checked}
          onChange={(e) => onCheck(e.target.checked)}
          aria-labelledby={`${htmlId}-name`}
          aria-describedby={item.sources.length > 0 ? `${htmlId}-sources` : undefined}
        />
        <span className="shopping-text">
          <span id={`${htmlId}-name`} className="shopping-name">
            {measure && <strong>{measure} </strong>}
            {shown.item}
          </span>
          {item.sources.length > 0 && (
            <span id={`${htmlId}-sources`} className="shopping-sources">
              For {item.sources.join(', ')}
            </span>
          )}
        </span>
      </label>
      <button
        ref={editButtonRef}
        type="button"
        className="icon-btn no-print"
        aria-label={`Edit ${name}`}
        onClick={onOpen}
      >
        <Pencil size={18} aria-hidden="true" />
      </button>
      <button type="button" className="icon-btn no-print" aria-label={`Delete ${name}`} onClick={onDelete}>
        <Trash2 size={18} aria-hidden="true" />
      </button>
    </li>
  );
}
