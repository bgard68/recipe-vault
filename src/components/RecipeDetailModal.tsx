import {
  Check,
  Clock,
  Copy,
  ExternalLink,
  Heart,
  Minus,
  Pencil,
  Plus,
  Printer,
  Star,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useDialogFocus } from '../hooks/useDialogFocus';
import type { Recipe } from '../types/recipe';
import { formatMinutes, safeExternalUrl, scaleAmount } from '../utils/format';

interface RecipeDetailModalProps {
  recipe: Recipe;
  onClose: () => void;
  onEdit: (recipe: Recipe) => void;
  onDuplicate: (recipe: Recipe) => void;
  /** Resolves once the delete has finished, successfully or not (the caller reports errors). */
  onDelete: (recipe: Recipe) => Promise<void>;
  onToggleFavorite: (recipe: Recipe) => void;
  onRate: (recipe: Recipe, rating: number) => void;
}

export function RecipeDetailModal({
  recipe,
  onClose,
  onEdit,
  onDuplicate,
  onDelete,
  onToggleFavorite,
  onRate,
}: RecipeDetailModalProps) {
  const [servings, setServings] = useState(recipe.servings);
  const [checkedIngredients, setCheckedIngredients] = useState<Set<string>>(new Set());
  const [checkedSteps, setCheckedSteps] = useState<Set<number>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const panelRef = useRef<HTMLDivElement | null>(null);
  useDialogFocus(panelRef);

  useEffect(() => {
    setServings(recipe.servings);
    setCheckedIngredients(new Set());
    setCheckedSteps(new Set());
    setConfirmDelete(false);
  }, [recipe.id, recipe.servings]);

  // One delete at a time, so a second click cannot send a second delete for a recipe that is
  // already gone. The ref blocks a second click at once, even one that arrives before React
  // re-renders; the state disables Confirm and Cancel for as long as the request runs.
  const deleteInFlight = useRef(false);
  const handleConfirmDelete = async () => {
    if (deleteInFlight.current) return;
    deleteInFlight.current = true;
    setDeleting(true);
    try {
      await onDelete(recipe);
    } finally {
      deleteInFlight.current = false;
      setDeleting(false);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const scaleFactor = recipe.servings > 0 ? servings / recipe.servings : 1;
  const totalTime = recipe.prepTime + recipe.cookTime;
  const sourceHref = safeExternalUrl(recipe.sourceUrl);

  const toggleIngredient = (id: string) => {
    setCheckedIngredients((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleStep = (idx: number) => {
    setCheckedSteps((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="detail-modal-title"
      onClick={onClose}
    >
      <div
        className="modal-panel modal-large printable-recipe"
        ref={panelRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header no-print">
          <div className="header-badges">
            <span className="category-pill inline">{recipe.category}</span>
            <span className={`difficulty-chip diff-${recipe.difficulty.toLowerCase()}`}>
              {recipe.difficulty}
            </span>
          </div>
          <div className="modal-actions">
            <button
              type="button"
              className={`icon-btn ${recipe.favorite ? 'is-favorite' : ''}`}
              onClick={() => onToggleFavorite(recipe)}
              title={recipe.favorite ? 'Remove from favorites' : 'Favorite'}
              aria-label="Toggle favorite"
            >
              <Heart size={18} fill={recipe.favorite ? 'currentColor' : 'none'} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => window.print()}
              title="Print recipe"
              aria-label="Print recipe"
            >
              <Printer size={18} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => onDuplicate(recipe)}
              title="Duplicate recipe"
              aria-label="Duplicate recipe"
            >
              <Copy size={18} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => onEdit(recipe)}
              title="Edit recipe"
              aria-label="Edit recipe"
            >
              <Pencil size={18} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={onClose}
              title="Close"
              aria-label="Close"
            >
              <X size={20} />
            </button>
          </div>
        </div>

        <div className="detail-scroll">
          {recipe.imageUrl && (
            <div className="detail-hero-wrap">
              <img src={recipe.imageUrl} alt={recipe.title} className="detail-hero-img" />
            </div>
          )}

          <div className="detail-intro">
            <h2 id="detail-modal-title" className="detail-title">
              {recipe.title}
            </h2>
            {recipe.description && (
              <p className="detail-description">{recipe.description}</p>
            )}

            <div className="detail-stats">
              <div className="stat-box">
                <Clock size={16} />
                <div>
                  <span className="stat-label">Prep</span>
                  <strong>{formatMinutes(recipe.prepTime)}</strong>
                </div>
              </div>
              <div className="stat-box">
                <Clock size={16} />
                <div>
                  <span className="stat-label">Cook</span>
                  <strong>{formatMinutes(recipe.cookTime)}</strong>
                </div>
              </div>
              <div className="stat-box">
                <Clock size={16} />
                <div>
                  <span className="stat-label">Total</span>
                  <strong>{formatMinutes(totalTime)}</strong>
                </div>
              </div>
              <div className="stat-box">
                <Users size={16} />
                <div>
                  <span className="stat-label">Servings</span>
                  <div className="scaler-controls">
                    <button
                      type="button"
                      className="scaler-btn no-print"
                      aria-label="Decrease servings"
                      onClick={() => setServings((s) => Math.max(1, s - 1))}
                    >
                      <Minus size={12} />
                    </button>
                    <strong>{servings}</strong>
                    <button
                      type="button"
                      className="scaler-btn no-print"
                      aria-label="Increase servings"
                      onClick={() => setServings((s) => Math.min(100, s + 1))}
                    >
                      <Plus size={12} />
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <div className="detail-rating-row no-print">
              <span className="rating-label">Your rating:</span>
              <div className="star-group" role="group" aria-label="Rate recipe">
                {[1, 2, 3, 4, 5].map((star) => (
                  <button
                    key={star}
                    type="button"
                    className={`star-btn ${star <= recipe.rating ? 'is-filled' : ''}`}
                    aria-label={`Rate ${star} star${star === 1 ? '' : 's'}`}
                    onClick={() => onRate(recipe, star === recipe.rating ? 0 : star)}
                  >
                    <Star size={18} fill={star <= recipe.rating ? 'currentColor' : 'none'} />
                  </button>
                ))}
              </div>

              {sourceHref && (
                <a
                  href={sourceHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="source-link"
                >
                  Original source <ExternalLink size={14} />
                </a>
              )}
            </div>

            {recipe.tags.length > 0 && (
              <div className="tag-row">
                {recipe.tags.map((tag) => (
                  <span key={tag} className="tag-chip">
                    #{tag}
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="detail-columns">
            <section className="detail-section">
              <div className="section-heading">
                <h3>Ingredients</h3>
                {scaleFactor !== 1 && (
                  <button
                    type="button"
                    className="text-link no-print"
                    onClick={() => setServings(recipe.servings)}
                  >
                    Reset ({recipe.servings} srv)
                  </button>
                )}
              </div>
              {recipe.ingredients.length === 0 ? (
                <p className="empty-inline">No ingredients listed yet.</p>
              ) : (
                <ul className="ingredient-checklist">
                  {recipe.ingredients.map((ing) => {
                    const checked = checkedIngredients.has(ing.id);
                    const amount = scaleAmount(ing.amount, scaleFactor);
                    return (
                      <li key={ing.id}>
                        <label className={`check-item ${checked ? 'is-checked' : ''}`}>
                          <input
                            name="ingredientDone"
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleIngredient(ing.id)}
                          />
                          <span className="custom-checkbox">
                            {checked && <Check size={12} />}
                          </span>
                          <span>
                            {(amount || ing.unit) && (
                              <strong className="ing-measure">
                                {[amount, ing.unit].filter(Boolean).join(' ')}{' '}
                              </strong>
                            )}
                            {ing.item}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section className="detail-section">
              <h3>Directions</h3>
              {recipe.steps.length === 0 ? (
                <p className="empty-inline">No steps added yet.</p>
              ) : (
                <ol className="steps-list">
                  {recipe.steps.map((step, index) => {
                    const checked = checkedSteps.has(index);
                    return (
                      <li key={`${index}-${step.slice(0, 12)}`}>
                        <button
                          type="button"
                          className={`step-row ${checked ? 'is-checked' : ''}`}
                          onClick={() => toggleStep(index)}
                        >
                          <span className="step-num">
                            {checked ? <Check size={14} /> : index + 1}
                          </span>
                          <span className="step-text">{step}</span>
                        </button>
                      </li>
                    );
                  })}
                </ol>
              )}

              {recipe.notes && (
                <div className="notes-box">
                  <h4>Chef&apos;s Notes</h4>
                  <p>{recipe.notes}</p>
                </div>
              )}
            </section>
          </div>
        </div>

        <div className="modal-footer no-print">
          {confirmDelete ? (
            <div className="confirm-delete">
              <span>Delete &ldquo;{recipe.title}&rdquo;?</span>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => void handleConfirmDelete()}
                disabled={deleting}
              >
                {deleting ? 'Deleting...' : 'Confirm Delete'}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setConfirmDelete(false)}
                disabled={deleting}
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="btn btn-danger-outline"
              onClick={() => setConfirmDelete(true)}
            >
              <Trash2 size={16} />
              Delete Recipe
            </button>
          )}

          <button type="button" className="btn btn-primary" onClick={() => onEdit(recipe)}>
            <Pencil size={16} />
            Edit Recipe
          </button>
        </div>
      </div>
    </div>
  );
}
