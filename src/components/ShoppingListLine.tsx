import { ArrowDown, ArrowUp, Check, GripVertical, Pencil, Trash2 } from 'lucide-react';
import { useId, useLayoutEffect, useRef, type ButtonHTMLAttributes } from 'react';
import { GRIP_BUTTON, type MoveDirection } from '../hooks/useMoveIngredient';
import { ignoreHeldEnter } from '../utils/ignoreHeldEnter';
import type { LineNews, ShownRow } from '../utils/openEdits';
import type { ItemFields } from '../utils/shoppingList';
import { itemText, shownItem } from '../utils/shoppingText';
import '../ingredientDrag.css';
import { MoreActionsMenu } from './MoreActionsMenu';
import { ShoppingListEditForm } from './ShoppingListEditForm';

interface ShoppingListLineProps {
  /** Its key lets the list find this line, to move focus to it and to drag it. */
  row: ShownRow;
  isFirst: boolean;
  isLast: boolean;
  isDragged: boolean;
  /** On a phone the arrows stay in view; else they are only while the keyboard is in the line's buttons. */
  showArrows: boolean;
  /** The drag and tap handlers, from useRowDrag. */
  gripProps: Pick<ButtonHTMLAttributes<HTMLButtonElement>, 'onPointerDown' | 'onClick'>;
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
 * One line: a wide area to check it off, arrows and a grip to move it, and buttons to edit and delete
 * it. To leave room for the item's name on a phone, those two are in a menu there, and the arrows
 * are hidden until the grip is tapped.
 */
export function ShoppingListLine({
  row,
  isFirst,
  isLast,
  isDragged,
  showArrows,
  gripProps,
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
      <li data-row-key={row.key} className={`shopping-line ${item.checked ? 'no-print' : ''}`}>
        <ShoppingListEditForm item={item} news={news} onCancel={onCancel} onSave={onSave} />
      </li>
    );
  }

  const moveButton = (direction: MoveDirection) => (
    <button
      type="button"
      className="icon-btn"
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
    <li
      ref={lineRef}
      className={`shopping-line ${item.checked ? 'is-checked no-print' : ''}`}
      data-row-key={row.key}
      data-dragged={isDragged ? '' : undefined}
      data-arrows={showArrows ? '' : undefined}
    >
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
      <div className="shopping-arrows no-print">
        {moveButton('up')}
        {moveButton('down')}
      </div>
      <button
        type="button"
        className="icon-btn shopping-grip no-print"
        aria-label={`Reorder ${name}`}
        aria-expanded={showArrows}
        title="Drag to reorder, or press to show the arrows"
        disabled={isFirst && isLast}
        {...GRIP_BUTTON}
        onKeyDown={ignoreHeldEnter}
        {...gripProps}
      >
        <GripVertical size={18} aria-hidden="true" />
      </button>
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
