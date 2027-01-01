import { Copy, Globe, Heart, Pencil, Printer, Send, Share2, X } from 'lucide-react';
import { useRef } from 'react';
import type { DemoSwitchAction } from '../hooks/useRecipeInDemo';
import type { Recipe } from '../types/recipe';
import { MoreActionsMenu, type MenuAction } from './MoreActionsMenu';

const DOUBLE_CLICK_MS = 1000;

/** `key`: for an action whose label changes, so that its button stays and keeps the focus. */
type HeaderAction = MenuAction & { key?: string };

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
  /** Left out where the device has no share menu: Send is then not offered. */
  onSend?: () => void;
  /** Only for the site's owner. */
  demo?: DemoSwitchAction;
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
  onSend,
  demo,
}:RecipeDetailHeaderProps) {
  const lastDuplicate = useRef(-Infinity);
  // The window stays as it was, so a double click would go unnoticed and save two copies.
  const duplicateOnce = () => {
    const now = performance.now();
    if (now - lastDuplicate.current < DOUBLE_CLICK_MS) return;
    lastDuplicate.current = now;
    onDuplicate(recipe);
  };

  const demoAction = demo && {
    key: 'demo',
    label: demo.inDemo ? 'Take out of the demo' : 'Put in the demo',
    icon: Globe,
    onSelect: demo.onPress,
    disabled: demo.disabled,
  };
  // Print is between Duplicate and Edit: beside Edit, Duplicate was pressed by mistake.
  const actions: HeaderAction[] = [
    ...(onShare ? [{ label: 'Share recipe', icon: Share2, onSelect: () => onShare(recipe) }] : []),
    ...(onSend ? [{ label: 'Send recipe', icon: Send, onSelect: onSend }] : []),
    ...(demoAction ? [demoAction] : []),
    { label: 'Duplicate recipe', icon: Copy, onSelect: duplicateOnce },
    { label: 'Print recipe', icon: Printer, onSelect: () => window.print() },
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
          aria-pressed={recipe.favorite}
        >
          <Heart size={18} fill={recipe.favorite ? 'currentColor' : 'none'} />
        </button>
        {actions.map(({ key, label, icon: Icon, onSelect, disabled }) => (
          <button
            key={key ?? label}
            type="button"
            className="icon-btn wide-only"
            onKeyDown={(e) => {
              // A held Enter key presses again and again, and would save a copy every second.
              if (e.key === 'Enter' && e.repeat) e.preventDefault();
            }}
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
