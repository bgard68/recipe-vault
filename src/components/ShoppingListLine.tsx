import { Pencil, Trash2 } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { itemText, type ItemFields, type ShoppingRow } from '../utils/shoppingList';
import { ShoppingListEditForm } from './ShoppingListEditForm';

interface ShoppingListLineProps {
  row: ShoppingRow;
  /** Lets the list find this line's checkbox to move focus to it. */
  lineId: string;
  onCheck: (checked: boolean) => void;
  /** `opened` is the row as it was when the form was opened, which is what the user edited. */
  onEdit: (opened: ShoppingRow, changes: Partial<ItemFields>) => void;
  onDelete: () => void;
}

/** One line: a wide area to check it off, and buttons to edit and delete it. */
export function ShoppingListLine({ row, lineId, onCheck, onEdit, onDelete }: ShoppingListLineProps) {
  const { item } = row;
  const [opened, setOpened] = useState<ShoppingRow | null>(null);
  const editing = opened !== null;
  const wasEditing = useRef(false);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const htmlId = useId();
  const name = itemText(item);
  const measure = [item.amount, item.unit].filter(Boolean).join(' ');

  // The form took focus with it when it closed.
  useLayoutEffect(() => {
    if (wasEditing.current && !editing) editButtonRef.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  if (opened) {
    return (
      <li className="shopping-line">
        <ShoppingListEditForm
          item={opened.item}
          onCancel={() => setOpened(null)}
          onSave={(changes) => {
            setOpened(null);
            onEdit(opened, changes);
          }}
        />
      </li>
    );
  }

  return (
    <li className={`shopping-line ${item.checked ? 'is-checked' : ''}`}>
      <label className="shopping-check">
        <input
          name="shoppingItemDone"
          type="checkbox"
          data-line={lineId}
          checked={item.checked}
          onChange={(e) => onCheck(e.target.checked)}
          aria-labelledby={`${htmlId}-name`}
          aria-describedby={item.sources.length > 0 ? `${htmlId}-sources` : undefined}
        />
        <span className="shopping-text">
          <span id={`${htmlId}-name`} className="shopping-name">
            {measure && <strong>{measure} </strong>}
            {item.item}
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
        onClick={() => setOpened(row)}
      >
        <Pencil size={18} aria-hidden="true" />
      </button>
      <button type="button" className="icon-btn no-print" aria-label={`Delete ${name}`} onClick={onDelete}>
        <Trash2 size={18} aria-hidden="true" />
      </button>
    </li>
  );
}
