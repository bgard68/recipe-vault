import { CalendarPlus, Clock, ExternalLink, Minus, Plus, ShoppingCart, Star, Users } from 'lucide-react';
import type { Dispatch, SetStateAction } from 'react';
import { usePhoto } from '../hooks/usePhoto';
import type { Recipe } from '../types/recipe';
import { formatMinutes, safeExternalUrl } from '../utils/format';

interface RecipeDetailIntroProps {
  recipe: Recipe;
  servings: number;
  setServings: Dispatch<SetStateAction<number>>;
  onRate: (recipe: Recipe, rating: number) => void;
  /** Each of the two action buttons is shown only when its handler is given. */
  onAddToShoppingList?: () => void;
  /** The shopping list is still loading. */
  addToListDisabled?: boolean;
  onPlan?: () => void;
}

function TimeStat({ label, minutes }: { label: string; minutes: number }) {
  return (
    <div className="stat-box">
      <Clock size={16} />
      <div>
        <span className="stat-label">{label}</span>
        <strong>{formatMinutes(minutes)}</strong>
      </div>
    </div>
  );
}

/**
 * The top of the recipe view: photo, title (the dialog's name), description, times, the
 * servings scaler, the shopping list and plan buttons, the star rating, the source link and the tags.
 */
export function RecipeDetailIntro({
  recipe,
  servings,
  setServings,
  onRate,
  onAddToShoppingList,
  addToListDisabled = false,
  onPlan,
}: RecipeDetailIntroProps) {
  const { photo, onPhotoError, ownPhotoFailed } = usePhoto(recipe);
  const sourceHref = safeExternalUrl(recipe.sourceUrl);

  return (
    <>
      {photo && (
        <div className="detail-hero-wrap">
          <img
            key={photo}
            src={photo}
            alt={recipe.title}
            className="detail-hero-img"
            onError={onPhotoError}
          />
        </div>
      )}

      <div className="detail-intro">
        {ownPhotoFailed && <p className="muted-copy no-print">Your photo can&apos;t be shown right now.</p>}
        <h2 id="detail-modal-title" className="detail-title">
          {recipe.title}
        </h2>
        {recipe.description && <p className="detail-description">{recipe.description}</p>}

        <div className="detail-stats">
          <TimeStat label="Prep" minutes={recipe.prepTime} />
          <TimeStat label="Cook" minutes={recipe.cookTime} />
          <TimeStat label="Total" minutes={recipe.prepTime + recipe.cookTime} />
          <div className="stat-box stat-servings">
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
                <strong aria-live="polite">{servings}</strong>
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

        {(onAddToShoppingList || onPlan) && (
          <div className="detail-actions no-print">
            {onAddToShoppingList && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={onAddToShoppingList}
                disabled={addToListDisabled}
              >
                <ShoppingCart size={16} /> Add to shopping list
              </button>
            )}
            {onPlan && (
              <button type="button" className="btn btn-secondary" onClick={onPlan}>
                <CalendarPlus size={16} /> Plan this recipe
              </button>
            )}
          </div>
        )}

        <div className="detail-rating-row no-print">
          <span className="rating-label">Your rating:</span>
          <div className="star-group" role="group" aria-label="Rate recipe">
            {[1, 2, 3, 4, 5].map((star) => (
              <button
                key={star}
                type="button"
                className={`star-btn ${star <= recipe.rating ? 'is-filled' : ''}`}
                aria-label={`Rate ${star} star${star === 1 ? '' : 's'}`}
                aria-pressed={star === recipe.rating}
                onClick={() => onRate(recipe, star === recipe.rating ? 0 : star)}
              >
                <Star size={18} fill={star <= recipe.rating ? 'currentColor' : 'none'} />
              </button>
            ))}
          </div>

          {sourceHref && (
            <a href={sourceHref} target="_blank" rel="noopener noreferrer" className="source-link">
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
    </>
  );
}
