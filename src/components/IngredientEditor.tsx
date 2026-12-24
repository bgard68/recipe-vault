import { Plus } from 'lucide-react';
import { useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { rowName, useMoveIngredient } from '../hooks/useMoveIngredient';
import { useQuickPaste, type QuickPaste } from '../hooks/useQuickPaste';
import { useRemoveRowFocus } from '../hooks/useRemoveRowFocus';
import { useRowDrag } from '../hooks/useRowDrag';
import type { Ingredient } from '../types/recipe';
import { ingredientRow, type IngredientRow } from '../utils/formRows';
import { ignoreHeldEnter } from '../utils/ignoreHeldEnter';
import { IngredientEditRow } from './IngredientEditRow';

interface IngredientEditorProps {
  ingredients: IngredientRow[];
  setIngredients: Dispatch<SetStateAction<IngredientRow[]>>;
  /** The quick-paste box, from a form that must know what is in it; without it the editor has its own. */
  quickPaste?: QuickPaste;
}

/** The recipe form's ingredient rows, with add, remove, reorder and a quick-paste list. */
export function IngredientEditor({ ingredients, setIngredients, quickPaste }: IngredientEditorProps) {
  const ownQuickPaste = useQuickPaste({ ingredients, setIngredients });
  const paste = quickPaste ?? ownQuickPaste;
  const { lastMove, movedRowRef, move, drop } = useMoveIngredient({ ingredients, setIngredients });
  const { listRef, addRef, rowRemoved } = useRemoveRowFocus();
  // The row whose grip was tapped, which shows its arrows until another tap.
  const [arrowsOn, setArrowsOn] = useState<string | null>(null);
  const { draggedKey, gripProps } = useRowDrag({
    listRef,
    onDrop: drop,
    onTap: (rowKey) => setArrowsOn((prev) => (prev === rowKey ? null : rowKey)),
  });
  const pasteToggleRef = useRef<HTMLButtonElement>(null);

  // Alternates, so that moving the same row again restarts its highlight (styles.css).
  const movedMark = lastMove && (lastMove.count % 2 === 0 ? 'even' : 'odd');

  // Rows are found by their form-only row key, not the stored ingredient id, which saved or
  // imported data does not guarantee to be unique.
  const updateIngredient = (
    rowKey: string,
    field: keyof Omit<Ingredient, 'id'>,
    value: string
  ) => {
    setIngredients((prev) =>
      prev.map((ing) => (ing.rowKey === rowKey ? { ...ing, [field]: value } : ing))
    );
  };

  const removeIngredient = (rowKey: string, index: number) => {
    setIngredients((prev) =>
      prev.length > 1 ? prev.filter((i) => i.rowKey !== rowKey) : [ingredientRow()]
    );
    rowRemoved(index, ingredients.length);
  };

  const appendPasted = () => {
    if (!paste.hasText) return;
    paste.append();
    // The pressed button closes with the box, which would leave the focus on the page body.
    pasteToggleRef.current?.focus();
  };

  return (
    <section className="form-section">
      <div className="section-heading">
        <h3>Ingredients</h3>
        <button
          ref={pasteToggleRef}
          type="button"
          className="text-link"
          onKeyDown={ignoreHeldEnter}
          onClick={paste.toggle}
        >
          {paste.isOpen ? 'Cancel paste' : 'Quick paste list'}
        </button>
      </div>

      {paste.isOpen && (
        <div className="bulk-paste-box">
          <textarea
            name="bulkIngredients"
            aria-label="Ingredients to paste, one per line"
            rows={4}
            value={paste.text}
            onChange={(e) => paste.setText(e.target.value)}
            placeholder={'Paste one ingredient per line:\n2 tbsp olive oil\n1/2 cup grated parmesan\n3 cloves garlic, minced'}
          />
          <button type="button" className="btn btn-secondary" onClick={appendPasted}>
            Add to ingredients
          </button>
        </div>
      )}

      {ingredients.length > 1 && (
        <p className="ingredient-hint">Drag the dots to reorder, or press them for arrows.</p>
      )}

      <div
        ref={listRef}
        className="dynamic-list ingredient-list"
        data-dragging={draggedKey !== null ? '' : undefined}
      >
        {ingredients.map((ing, index) => (
          <IngredientEditRow
            key={ing.rowKey}
            ingredient={ing}
            name={rowName(ingredients, index)}
            isFirst={index === 0}
            isLast={index === ingredients.length - 1}
            movedMark={movedMark && ing.rowKey === lastMove.rowKey ? movedMark : undefined}
            rowRef={ing.rowKey === lastMove?.rowKey ? movedRowRef : undefined}
            isDragged={ing.rowKey === draggedKey}
            showArrows={ing.rowKey === arrowsOn}
            gripProps={gripProps(ing.rowKey)}
            onChange={(field, value) => updateIngredient(ing.rowKey, field, value)}
            onMove={(direction) => move(index, direction)}
            onRemove={() => removeIngredient(ing.rowKey, index)}
          />
        ))}
        {/* Always in the page, so its text is announced; the key makes a repeated message new. */}
        <div className="sr-only" aria-live="polite">
          {lastMove && <p key={lastMove.count}>{lastMove.message}</p>}
        </div>
      </div>
      <button
        ref={addRef}
        type="button"
        className="btn btn-ghost small"
        onKeyDown={ignoreHeldEnter}
        onClick={() => setIngredients((prev) => [...prev, ingredientRow()])}
      >
        <Plus size={15} /> Add ingredient
      </button>
    </section>
  );
}
