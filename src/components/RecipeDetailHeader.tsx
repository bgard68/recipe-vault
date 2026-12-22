import { Copy, Heart, Pencil, Printer, Share2, X } from 'lucide-react';
import type { Recipe } from '../types/recipe';
import { MoreActionsMenu, type MenuAction } from './MoreActionsMenu';

interface RecipeDetailHeaderProps {
  recipe: Recipe;
  /** See RecipeDetailModal. */
  editDisabled?: boolean;
  onClose: () => void;
  onEdit: (recipe: Recipe) => void;
  onDuplicate: (recipe: Recipe) => void;
  onToggleFavorite: (recipe: Recipe) => void;
  /** Left out where a recipe cannot be shared: Share is then not offered. */
  onShare?: (recipe: Recipe) => void;
}

/**
 * The recipe view's top bar: category and difficulty, then the actions. On a phone all but
 * favorite and close are in the More menu; the stylesheet shows one form or the other.
 */
export function RecipeDetailHeader({
  recipe,
  editDisabled = false,
  onClose,
  onEdit,
  onDuplicate,
  onToggleFavorite,
  onShare,
}: RecipeDetailHeaderProps) {
  const actions: MenuAction[] = [
    ...(onShare ? [{ label: 'Share recipe', icon: Share2, onSelect: () => onShare(recipe) }] : []),
    { label: 'Print recipe', icon: Printer, onSelect: () => window.print() },
    { label: 'Duplicate recipe', icon: Copy, onSelect: () => onDuplicate(recipe) },
    { label: 'Edit recipe', icon: Pencil, onSelect: () => onEdit(recipe), disabled: editDisabled },
  ];

  return (
    <div className="modal-header detail-header no-print">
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
        {actions.map(({ label, icon: Icon, onSelect, disabled }) => (
          <button
            key={label}
            type="button"
            className="icon-btn wide-only"
            onClick={onSelect}
            disabled={disabled}
            title={label}
            aria-label={label}
          >
            <Icon size={18} />
          </button>
        ))}
        <div className="narrow-only">
          <MoreActionsMenu actions={actions} />
        </div>
        <button type="button" className="icon-btn" onClick={onClose} title="Close" aria-label="Close">
          <X size={20} />
        </button>
      </div>
    </div>
  );
}
