import { Copy, Heart, Pencil, Printer, X } from 'lucide-react';
import type { Recipe } from '../types/recipe';

interface RecipeDetailHeaderProps {
  recipe: Recipe;
  /** See RecipeDetailModal. */
  editDisabled?: boolean;
  onClose: () => void;
  onEdit: (recipe: Recipe) => void;
  onDuplicate: (recipe: Recipe) => void;
  onToggleFavorite: (recipe: Recipe) => void;
}

/** The recipe view's top bar: category and difficulty, then favorite, print, copy, edit, close. */
export function RecipeDetailHeader({
  recipe,
  editDisabled = false,
  onClose,
  onEdit,
  onDuplicate,
  onToggleFavorite,
}: RecipeDetailHeaderProps) {
  return (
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
          disabled={editDisabled}
          title="Edit recipe"
          aria-label="Edit recipe"
        >
          <Pencil size={18} />
        </button>
        <button type="button" className="icon-btn" onClick={onClose} title="Close" aria-label="Close">
          <X size={20} />
        </button>
      </div>
    </div>
  );
}
