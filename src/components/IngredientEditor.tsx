import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useState, type Dispatch, type SetStateAction } from 'react';
import { rowName, useMoveIngredient, type MoveDirection } from '../hooks/useMoveIngredient';
import type { Ingredient } from '../types/recipe';
import { ingredientRow, type IngredientRow } from '../utils/formRows';
import { parsePastedIngredient } from '../utils/pastedAmount';

interface IngredientEditorProps {
  ingredients: IngredientRow[];
  setIngredients: Dispatch<SetStateAction<IngredientRow[]>>;
}

/** The recipe form's ingredient rows, with add, remove, move up or down and a quick-paste list. */
export function IngredientEditor({ ingredients, setIngredients }: IngredientEditorProps) {
  const [bulkMode, setBulkMode] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const { lastMove, movedRowRef, move } = useMoveIngredient({ ingredients, setIngredients });

  // Alternates, so that moving the same row again restarts its highlight (styles.css).
  const movedMark = lastMove && (lastMove.count % 2 === 0 ? 'even' : 'odd');

  const moveButton = (index: number, direction: MoveDirection) => (
    <button
      type="button"
      className="icon-btn"
      data-move={direction}
      aria-label={`Move ${rowName(ingredients, index)} ${direction}`}
      disabled={direction === 'up' ? index === 0 : index === ingredients.length - 1}
      onKeyDown={(e) => {
        // A held Enter key would keep pressing after focus switches to the other button at the
        // end of the list, and carry the row all the way back.
        if (e.key === 'Enter' && e.repeat) e.preventDefault();
      }}
      onClick={() => move(index, direction)}
    >
      {direction === 'up' ? <ArrowUp size={16} /> : <ArrowDown size={16} />}
    </button>
  );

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

  const applyBulkIngredients = () => {
    // A line copied from a table has tabs, which the reader does not expect.
    const lines = bulkText
      .split('\n')
      .map((l) => l.replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    if (lines.length === 0) return;

    const parsed = lines.map((line) => ingredientRow(parsePastedIngredient(line)));
    setIngredients((prev) => {
      const existing = prev.filter((i) => i.item.trim());
      return [...existing, ...parsed];
    });
    setBulkText('');
    setBulkMode(false);
  };

  return (
    <section className="form-section">
      <div className="section-heading">
        <h3>Ingredients</h3>
        <button
          type="button"
          className="text-link"
          onClick={() => setBulkMode((v) => !v)}
        >
          {bulkMode ? 'Cancel paste' : 'Quick paste list'}
        </button>
      </div>

      {bulkMode && (
        <div className="bulk-paste-box">
          <textarea
            name="bulkIngredients"
            aria-label="Ingredients to paste, one per line"
            rows={4}
            value={bulkText}
            onChange={(e) => setBulkText(e.target.value)}
            placeholder={'Paste one ingredient per line:\n2 tbsp olive oil\n1/2 cup grated parmesan\n3 cloves garlic, minced'}
          />
          <button
            type="button"
            className="btn btn-secondary"
            onClick={applyBulkIngredients}
          >
            Parse &amp; Append
          </button>
        </div>
      )}

      <div className="dynamic-list ingredient-list">
        {ingredients.map((ing, index) => (
          <div
            key={ing.rowKey}
            ref={ing.rowKey === lastMove?.rowKey ? movedRowRef : undefined}
            className="ingredient-edit-row"
            data-moved={movedMark && ing.rowKey === lastMove.rowKey ? movedMark : undefined}
          >
            <input
              name="ingredientAmount"
              type="text"
              placeholder="Qty"
              value={ing.amount}
              onChange={(e) => updateIngredient(ing.rowKey, 'amount', e.target.value)}
              aria-label="Quantity"
            />
            <input
              name="ingredientUnit"
              type="text"
              placeholder="Unit"
              value={ing.unit}
              onChange={(e) => updateIngredient(ing.rowKey, 'unit', e.target.value)}
              aria-label="Unit"
            />
            <input
              name="ingredientItem"
              type="text"
              placeholder="Ingredient name"
              value={ing.item}
              onChange={(e) => updateIngredient(ing.rowKey, 'item', e.target.value)}
              aria-label="Ingredient"
            />
            <div className="ingredient-row-actions">
              {moveButton(index, 'up')}
              {moveButton(index, 'down')}
              <button
                type="button"
                className="icon-btn"
                aria-label="Remove ingredient"
                onClick={() =>
                  setIngredients((prev) =>
                    prev.length > 1 ? prev.filter((i) => i.rowKey !== ing.rowKey) : [ingredientRow()]
                  )
                }
              >
                <Trash2 size={16} />
              </button>
            </div>
          </div>
        ))}
        {/* Always in the page, so its text is announced; the key makes a repeated message new. */}
        <div className="sr-only" aria-live="polite">
          {lastMove && <p key={lastMove.count}>{lastMove.message}</p>}
        </div>
      </div>
      <button
        type="button"
        className="btn btn-ghost small"
        onClick={() => setIngredients((prev) => [...prev, ingredientRow()])}
      >
        <Plus size={15} /> Add ingredient
      </button>
    </section>
  );
}
