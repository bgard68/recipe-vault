import { Clock, ExternalLink, Minus, Plus, Star, Users } from 'lucide-react';
import type { Dispatch, SetStateAction } from 'react';
import type { Recipe } from '../types/recipe';
import { formatMinutes, safeExternalUrl } from '../utils/format';

interface RecipeDetailIntroProps {
  recipe: Recipe;
  servings: number;
  setServings: Dispatch<SetStateAction<number>>;
  onRate: (recipe: Recipe, rating: number) => void;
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
 * servings scaler, the star rating, the source link and the tags.
 */
export function RecipeDetailIntro({ recipe, servings, setServings, onRate }: RecipeDetailIntroProps) {
  const sourceHref = safeExternalUrl(recipe.sourceUrl);

  return (
    <>
      {recipe.imageUrl && (
        <div className="detail-hero-wrap">
          <img src={recipe.imageUrl} alt={recipe.title} className="detail-hero-img" />
        </div>
      )}

      <div className="detail-intro">
        <h2 id="detail-modal-title" className="detail-title">
          {recipe.title}
        </h2>
        {recipe.description && <p className="detail-description">{recipe.description}</p>}

        <div className="detail-stats">
          <TimeStat label="Prep" minutes={recipe.prepTime} />
          <TimeStat label="Cook" minutes={recipe.cookTime} />
          <TimeStat label="Total" minutes={recipe.prepTime + recipe.cookTime} />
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
