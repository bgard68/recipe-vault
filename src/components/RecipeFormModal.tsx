import { Plus, Star, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  RECIPE_CATEGORIES,
  RECIPE_DIFFICULTIES,
  type Ingredient,
  type Recipe,
  type RecipeCategory,
  type RecipeDifficulty,
  type RecipeInput,
} from '../types/recipe';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { formSaveErrorMessage, reportError } from '../utils/errors';
import { makeId, parseIngredientLine } from '../utils/format';

interface RecipeFormModalProps {
  initial?: Recipe | null;
  saving: boolean;
  onCancel: () => void;
  onSubmit: (input: RecipeInput) => Promise<void>;
}

const emptyIngredient = (): Ingredient => ({
  id: makeId('ing'),
  amount: '',
  unit: '',
  item: '',
});

export function RecipeFormModal({
  initial,
  saving,
  onCancel,
  onSubmit,
}: RecipeFormModalProps) {
  const [title, setTitle] = useState(initial?.title ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [category, setCategory] = useState<RecipeCategory>(initial?.category ?? 'Dinner');
  const [difficulty, setDifficulty] = useState<RecipeDifficulty>(
    initial?.difficulty ?? 'Medium'
  );
  const [prepTime, setPrepTime] = useState(String(initial?.prepTime ?? 10));
  const [cookTime, setCookTime] = useState(String(initial?.cookTime ?? 20));
  const [servings, setServings] = useState(String(initial?.servings ?? 4));
  const [rating, setRating] = useState(initial?.rating ?? 0);
  const [favorite, setFavorite] = useState(initial?.favorite ?? false);
  const [tagsInput, setTagsInput] = useState(initial?.tags.join(', ') ?? '');
  const [imageUrl, setImageUrl] = useState(initial?.imageUrl ?? '');
  const [sourceUrl, setSourceUrl] = useState(initial?.sourceUrl ?? '');
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [ingredients, setIngredients] = useState<Ingredient[]>(
    initial?.ingredients.length ? initial.ingredients : [emptyIngredient()]
  );
  const [steps, setSteps] = useState<string[]>(
    initial?.steps.length ? initial.steps : ['']
  );
  const [bulkMode, setBulkMode] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [error, setError] = useState('');

  // Every way out of the form goes through here. While a save is in flight the form stays
  // open, so a failed save can still show its error and a late success cannot close a form
  // opened after it. Typed changes are only thrown away after the user confirms.
  const [dirty, setDirty] = useState(false);
  const requestClose = useCallback(() => {
    if (saving) return;
    if (dirty && !window.confirm('Discard your changes to this recipe?')) return;
    onCancel();
  }, [saving, dirty, onCancel]);

  // A click only closes the form when it both starts and ends on the backdrop: dragging a text
  // selection out of a field and releasing over the backdrop is not a request to close.
  const pressStartedOnBackdrop = useRef(false);

  const panelRef = useRef<HTMLFormElement>(null);
  useDialogFocus(panelRef);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') requestClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [requestClose]);

  const updateIngredient = (id: string, field: keyof Omit<Ingredient, 'id'>, value: string) => {
    setIngredients((prev) =>
      prev.map((ing) => (ing.id === id ? { ...ing, [field]: value } : ing))
    );
  };

  const applyBulkIngredients = () => {
    const lines = bulkText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return;

    const parsed = lines.map((line) => parseIngredientLine(line, makeId('ing')));
    setIngredients((prev) => {
      const existing = prev.filter((i) => i.item.trim());
      return [...existing, ...parsed];
    });
    setBulkText('');
    setBulkMode(false);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError('Please enter a recipe title.');
      return;
    }
    setError('');

    const cleanIngredients = ingredients
      .map((i) => ({
        id: i.id,
        amount: i.amount.trim(),
        unit: i.unit.trim(),
        item: i.item.trim(),
      }))
      .filter((i) => i.item.length > 0);

    const cleanSteps = steps.map((s) => s.trim()).filter(Boolean);
    const cleanTags = Array.from(
      new Set(
        tagsInput
          .split(',')
          .map((t) => t.trim().toLowerCase())
          .filter(Boolean)
      )
    );

    try {
      await onSubmit({
        title: title.trim(),
        description: description.trim(),
        category,
        difficulty,
        prepTime: Math.max(0, Number(prepTime) || 0),
        cookTime: Math.max(0, Number(cookTime) || 0),
        servings: Math.max(1, Number(servings) || 1),
        rating,
        favorite,
        tags: cleanTags,
        ingredients: cleanIngredients,
        steps: cleanSteps,
        notes: notes.trim(),
        imageUrl: imageUrl.trim() || undefined,
        sourceUrl: sourceUrl.trim() || undefined,
      });
    } catch (err) {
      reportError('Save recipe', err);
      // A new recipe still being saved (409) keeps the form open with a "press Save again"
      // message; Save then resends the same key, so it cannot save twice.
      setError(formSaveErrorMessage(err, !initial));
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="form-modal-title"
      onMouseDown={(e) => {
        pressStartedOnBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (pressStartedOnBackdrop.current && e.target === e.currentTarget) requestClose();
      }}
    >
      <form
        ref={panelRef}
        className="modal-panel modal-large"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onChange={() => setDirty(true)}
        onSubmit={(e) => void handleSubmit(e)}
      >
        <div className="modal-header">
          <h2 id="form-modal-title" className="modal-heading">
            {initial ? 'Edit Recipe' : 'Add New Recipe'}
          </h2>
          <button
            type="button"
            className="icon-btn"
            onClick={requestClose}
            aria-label="Close form"
          >
            <X size={20} />
          </button>
        </div>

        <div className="form-scroll">
          {error && <div className="form-error">{error}</div>}

          <div className="form-grid">
            <label className="field span-2">
              <span>Title *</span>
              <input
                name="title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Rosemary Roasted Potatoes"
                required
                autoFocus
              />
            </label>

            <label className="field span-2">
              <span>Short Description</span>
              <textarea
                name="description"
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Crispy edges, fluffy centers, tossed with garlic and fresh herbs."
              />
            </label>

            <label className="field">
              <span>Category</span>
              <select
                name="category"
                value={category}
                onChange={(e) => setCategory(e.target.value as RecipeCategory)}
              >
                {RECIPE_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              <span>Difficulty</span>
              <select
                name="difficulty"
                value={difficulty}
                onChange={(e) => setDifficulty(e.target.value as RecipeDifficulty)}
              >
                {RECIPE_DIFFICULTIES.map((diff) => (
                  <option key={diff} value={diff}>
                    {diff}
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              <span>Prep (min)</span>
              <input
                name="prepTime"
                type="number"
                min={0}
                value={prepTime}
                onChange={(e) => setPrepTime(e.target.value)}
              />
            </label>

            <label className="field">
              <span>Cook (min)</span>
              <input
                name="cookTime"
                type="number"
                min={0}
                value={cookTime}
                onChange={(e) => setCookTime(e.target.value)}
              />
            </label>

            <label className="field">
              <span>Servings</span>
              <input
                name="servings"
                type="number"
                min={1}
                value={servings}
                onChange={(e) => setServings(e.target.value)}
              />
            </label>

            <div className="field">
              <span>Rating</span>
              <div className="star-group compact">
                {[1, 2, 3, 4, 5].map((star) => (
                  <button
                    key={star}
                    type="button"
                    className={`star-btn ${star <= rating ? 'is-filled' : ''}`}
                    aria-label={`Set rating to ${star}`}
                    onClick={() => setRating(star === rating ? 0 : star)}
                  >
                    <Star size={18} fill={star <= rating ? 'currentColor' : 'none'} />
                  </button>
                ))}
              </div>
            </div>

            <label className="field span-2">
              <span>Tags (comma-separated)</span>
              <input
                name="tags"
                type="text"
                value={tagsInput}
                onChange={(e) => setTagsInput(e.target.value)}
                placeholder="weeknight, vegetarian, one-pan"
              />
            </label>

            <label className="field">
              <span>Photo URL (optional)</span>
              <input
                name="imageUrl"
                type="url"
                value={imageUrl}
                onChange={(e) => setImageUrl(e.target.value)}
                placeholder="https://example.com/photo.jpg"
              />
            </label>

            <label className="field">
              <span>Source URL (optional)</span>
              <input
                name="sourceUrl"
                type="url"
                value={sourceUrl}
                onChange={(e) => setSourceUrl(e.target.value)}
                placeholder="https://example.com/original-recipe"
              />
            </label>
          </div>

          <label className="checkbox-inline">
            <input
              name="favorite"
              type="checkbox"
              checked={favorite}
              onChange={(e) => setFavorite(e.target.checked)}
            />
            <span>Mark as favorite</span>
          </label>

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

            <div className="dynamic-list">
              {ingredients.map((ing) => (
                <div key={ing.id} className="ingredient-edit-row">
                  <input
                    name="ingredientAmount"
                    type="text"
                    placeholder="Qty"
                    value={ing.amount}
                    onChange={(e) => updateIngredient(ing.id, 'amount', e.target.value)}
                    aria-label="Quantity"
                  />
                  <input
                    name="ingredientUnit"
                    type="text"
                    placeholder="Unit"
                    value={ing.unit}
                    onChange={(e) => updateIngredient(ing.id, 'unit', e.target.value)}
                    aria-label="Unit"
                  />
                  <input
                    name="ingredientItem"
                    type="text"
                    placeholder="Ingredient name"
                    value={ing.item}
                    onChange={(e) => updateIngredient(ing.id, 'item', e.target.value)}
                    aria-label="Ingredient"
                  />
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="Remove ingredient"
                    onClick={() =>
                      setIngredients((prev) =>
                        prev.length > 1 ? prev.filter((i) => i.id !== ing.id) : [emptyIngredient()]
                      )
                    }
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              ))}
            </div>
            <button
              type="button"
              className="btn btn-ghost small"
              onClick={() => setIngredients((prev) => [...prev, emptyIngredient()])}
            >
              <Plus size={15} /> Add ingredient
            </button>
          </section>

          <section className="form-section">
            <h3>Directions</h3>
            <div className="dynamic-list">
              {steps.map((step, index) => (
                <div key={index} className="step-edit-row">
                  <span className="step-edit-num">{index + 1}</span>
                  <textarea
                    name="step"
                    rows={2}
                    placeholder={`Step ${index + 1}...`}
                    value={step}
                    onChange={(e) =>
                      setSteps((prev) =>
                        prev.map((s, i) => (i === index ? e.target.value : s))
                      )
                    }
                  />
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Remove step ${index + 1}`}
                    onClick={() =>
                      setSteps((prev) =>
                        prev.length > 1 ? prev.filter((_, i) => i !== index) : ['']
                      )
                    }
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              ))}
            </div>
            <button
              type="button"
              className="btn btn-ghost small"
              onClick={() => setSteps((prev) => [...prev, ''])}
            >
              <Plus size={15} /> Add step
            </button>
          </section>

          <label className="field span-2">
            <span>Chef&apos;s Notes</span>
            <textarea
              name="notes"
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Substitutions, storage tips, or serving suggestions..."
            />
          </label>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={requestClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Saving...' : initial ? 'Save Changes' : 'Create Recipe'}
          </button>
        </div>
      </form>
    </div>
  );
}
