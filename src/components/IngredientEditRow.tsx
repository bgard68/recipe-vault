import { ArrowDown, ArrowUp, GripVertical, Trash2 } from 'lucide-react';
import type { ButtonHTMLAttributes, Ref } from 'react';
import { GRIP_BUTTON, type MoveDirection } from '../hooks/useMoveIngredient';
import { REMOVE_BUTTON } from '../hooks/useRemoveRowFocus';
import type { Ingredient } from '../types/recipe';
import type { IngredientRow } from '../utils/formRows';
import { ignoreHeldEnter } from '../utils/ignoreHeldEnter';
import '../ingredientDrag.css';

interface IngredientEditRowProps {
  ingredient: IngredientRow;
  /** What the row is called in its buttons: see rowName. */
  name: string;
  isFirst: boolean;
  isLast: boolean;
  /** Set on the row moved last, for its highlight. */
  movedMark?: 'odd' | 'even';
  rowRef?: Ref<HTMLDivElement>;
  isDragged: boolean;
  /** The arrows stay in view; else they are only while the keyboard is in the row's buttons. */
  showArrows: boolean;
  /** The drag and tap handlers, from useRowDrag. */
  gripProps: Pick<ButtonHTMLAttributes<HTMLButtonElement>, 'onPointerDown' | 'onClick'>;
  onChange: (field: keyof Omit<Ingredient, 'id'>, value: string) => void;
  onMove: (direction: MoveDirection) => void;
  onRemove: () => void;
}

/** One ingredient in the recipe form: its fields, the grip to drag it by, its arrows, and remove. */
export function IngredientEditRow({
  ingredient,
  name,
  isFirst,
  isLast,
  movedMark,
  rowRef,
  isDragged,
  showArrows,
  gripProps,
  onChange,
  onMove,
  onRemove,
}: IngredientEditRowProps) {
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
      {direction === 'up' ? <ArrowUp size={16} /> : <ArrowDown size={16} />}
    </button>
  );

  return (
    <div
      ref={rowRef}
      className="ingredient-edit-row"
      data-row-key={ingredient.rowKey}
      data-moved={movedMark}
      data-dragged={isDragged ? '' : undefined}
      data-arrows={showArrows ? '' : undefined}
    >
      <input
        name="ingredientAmount"
        type="text"
        placeholder="Qty"
        value={ingredient.amount}
        onChange={(e) => onChange('amount', e.target.value)}
        aria-label="Quantity"
      />
      <input
        name="ingredientUnit"
        type="text"
        placeholder="Unit"
        value={ingredient.unit}
        onChange={(e) => onChange('unit', e.target.value)}
        aria-label="Unit"
      />
      <input
        name="ingredientItem"
        type="text"
        placeholder="Ingredient name"
        value={ingredient.item}
        onChange={(e) => onChange('item', e.target.value)}
        aria-label="Ingredient"
      />
      <div className="ingredient-row-actions">
        <div className="ingredient-arrows">
          {moveButton('up')}
          {moveButton('down')}
        </div>
        <button
          type="button"
          className="icon-btn ingredient-grip"
          aria-label={`Reorder ${name}`}
          aria-expanded={showArrows}
          title="Drag to reorder, or press to show the arrows"
          disabled={isFirst && isLast}
          {...GRIP_BUTTON}
          onKeyDown={ignoreHeldEnter}
          {...gripProps}
        >
          <GripVertical size={18} />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="Remove ingredient"
          {...REMOVE_BUTTON}
          onKeyDown={ignoreHeldEnter}
          onClick={onRemove}
        >
          <Trash2 size={16} />
        </button>
      </div>
    </div>
  );
}
