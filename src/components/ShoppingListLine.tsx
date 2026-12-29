import { ArrowDown, ArrowUp, Check, Pencil, Trash2 } from 'lucide-react';
import { useId, useLayoutEffect, useRef } from 'react';
import type { MoveDirection } from '../hooks/useMoveIngredient';
import { ignoreHeldEnter } from '../utils/ignoreHeldEnter';
import type { LineNews, ShownRow } from '../utils/openEdits';
import type { ItemFields } from '../utils/shoppingList';
import { itemText, shownItem } from '../utils/shoppingText';
import { MoreActionsMenu } from './MoreActionsMenu';
import { ShoppingListEditForm } from './ShoppingListEditForm';

interface ShoppingListLineProps {
  /** Its key lets the list find this line to move focus to it. */
  row: ShownRow;
  isFirst: boolean;
  isLast: boolean;
  /** What another device did to the line while its form is open. */
  news: LineNews | null;
  onCheck: (checked: boolean) => void;
  onMove: (direction: MoveDirection) => void;
  /** Whether the form is open is the list's to know: it keeps the line in its place meanwhile. */
  onOpen: () => void;
  onCancel: () => void;
  onSave: (changes: Partial<ItemFields>) => void;
  onDelete: () => void;
}

/**
 * One line: a wide area to check it off, arrows to move it, and buttons to edit and delete it, which
 * on a phone are in a menu, to leave room for the item's name.
 */
export function ShoppingListLine({
  row,
  isFirst,
  isLast,
  news,
  onCheck,
  onMove,
  onOpen,
  onCancel,
  onSave,
  onDelete,
}: ShoppingListLineProps) {
  const { item, open: editing } = row;
  const wasEditing = useRef(false);
  const lineRef = useRef<HTMLLIElement>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const htmlId = useId();
  const name = itemText(item);
  const shown = shownItem(item);
  const measure = [shown.amount, shown.unit].filter(Boolean).join(' ');

  // The form took focus with it when it closed.
  useLayoutEffect(() => {
    if (wasEditing.current && !editing) {
      editButtonRef.current?.focus();
      // On a phone that button is hidden and cannot take focus; the menu's has its place.
      if (document.activeElement !== editButtonRef.current) {
        lineRef.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')?.focus();
      }
    }
    wasEditing.current = editing;
  }, [editing]);

  if (editing) {
    return (
      <li className={`shopping-line ${item.checked ? 'no-print' : ''}`}>
        <ShoppingListEditForm item={item} news={news} onCancel={onCancel} onSave={onSave} />
      </li>
    );
  }

  const moveButton = (direction: MoveDirection) => (
    <button
      type="button"
      className="icon-btn no-print"
      data-move={direction}
      aria-label={`Move ${name} ${direction}`}
      disabled={direction === 'up' ? isFirst : isLast}
      onKeyDown={ignoreHeldEnter}
      onClick={() => onMove(direction)}
    >
      {direction === 'up' ? <ArrowUp size={18} aria-hidden="true" /> : <ArrowDown size={18} aria-hidden="true" />}
    </button>
  );

  // What is checked off is not to be bought, so it is not on the printed list.
  return (
    <li ref={lineRef} data-row={row.key} className={`shopping-line ${item.checked ? 'is-checked no-print' : ''}`}>
      <label className="shopping-check">
        <input
          name="shoppingItemDone"
          type="checkbox"
          checked={item.checked}
          onChange={(e) => onCheck(e.target.checked)}
          aria-labelledby={`${htmlId}-name`}
          aria-describedby={item.sources.length > 0 ? `${htmlId}-sources` : undefined}
        />
        <span className="custom-checkbox">{item.checked && <Check size={14} aria-hidden="true" />}</span>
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
      {moveButton('up')}
      {moveButton('down')}
      <button
        ref={editButtonRef}
        type="button"
        className="icon-btn wide-only no-print"
        aria-label={`Edit ${name}`}
        onClick={onOpen}
      >
        <Pencil size={18} aria-hidden="true" />
      </button>
      <button type="button" className="icon-btn wide-only no-print" aria-label={`Delete ${name}`} onClick={onDelete}>
        <Trash2 size={18} aria-hidden="true" />
      </button>
      <div className="narrow-only no-print">
        <MoreActionsMenu
          name={`More actions for ${name}`}
          actions={[
            { label: 'Edit', icon: Pencil, onSelect: onOpen },
            { label: 'Delete', icon: Trash2, onSelect: onDelete },
          ]}
        />
      </div>
    </li>
  );
}
