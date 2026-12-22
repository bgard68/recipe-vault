import { Clock, Heart, Star, Users } from 'lucide-react';
import { usePhoto } from '../hooks/usePhoto';
import type { Recipe, RecipeCategory } from '../types/recipe';
import { formatMinutes } from '../utils/format';

interface RecipeCardProps {
  recipe: Recipe;
  onOpen: (recipe: Recipe) => void;
  onToggleFavorite: (recipe: Recipe) => void;
}

const CATEGORY_EMOJI: Record<RecipeCategory, string> = {
  Breakfast: '🍳',
  Lunch: '🥗',
  Dinner: '🍝',
  Dessert: '🍰',
  Snack: '🥨',
  Drink: '🍹',
  Baking: '🍪',
  Side: '🥕',
};

export function RecipeCard({ recipe, onOpen, onToggleFavorite }: RecipeCardProps) {
  const { showPhoto, onPhotoError } = usePhoto(recipe.imageUrl);
  const totalTime = recipe.prepTime + recipe.cookTime;
  const coverClass = `recipe-cover cover-${recipe.category.toLowerCase()}`;

  return (
    <article className="recipe-card">
      {/* Mouse convenience only: the title button below is the keyboard and screen-reader
          way to open the recipe, so the favorite button is not nested inside another control. */}
      <div className={coverClass} onClick={() => onOpen(recipe)}>
        {showPhoto ? (
          <img
            key={recipe.imageUrl}
            src={recipe.imageUrl}
            alt={recipe.title}
            className="recipe-cover-img"
            loading="lazy"
            onError={onPhotoError}
          />
        ) : (
          <div className="recipe-cover-art" aria-hidden="true">
            <span className="recipe-cover-emoji">{CATEGORY_EMOJI[recipe.category]}</span>
          </div>
        )}

        <span className="category-pill">{recipe.category}</span>

        <button
          type="button"
          className={`fav-btn ${recipe.favorite ? 'is-favorite' : ''}`}
          aria-label={recipe.favorite ? 'Remove from favorites' : 'Add to favorites'}
          aria-pressed={recipe.favorite}
          onClick={(e) => {
            e.stopPropagation();
            onToggleFavorite(recipe);
          }}
        >
          <Heart size={18} fill={recipe.favorite ? 'currentColor' : 'none'} />
        </button>
      </div>

      <div className="recipe-card-body">
        <div className="recipe-card-header">
          <h3 className="recipe-card-title">
            <button
              type="button"
              className="title-link-btn"
              onClick={() => onOpen(recipe)}
            >
              {recipe.title}
            </button>
          </h3>
          {recipe.rating > 0 && (
            <span className="rating-badge" aria-label={`Rated ${recipe.rating} out of 5`}>
              <Star size={14} fill="currentColor" />
              {recipe.rating}
            </span>
          )}
        </div>

        <p className="recipe-card-desc">
          {recipe.description || 'No description added yet.'}
        </p>

        <div className="recipe-meta-row">
          <span className="meta-item">
            <Clock size={14} />
            {formatMinutes(totalTime)}
          </span>
          <span className="meta-item">
            <Users size={14} />
            {recipe.servings}
          </span>
          <span className={`difficulty-chip diff-${recipe.difficulty.toLowerCase()}`}>
            {recipe.difficulty}
          </span>
        </div>

        {recipe.tags.length > 0 && (
          <div className="tag-row">
            {recipe.tags.slice(0, 3).map((tag) => (
              <span key={tag} className="tag-chip">
                #{tag}
              </span>
            ))}
            {recipe.tags.length > 3 && (
              <span className="tag-chip muted">+{recipe.tags.length - 3}</span>
            )}
          </div>
        )}
      </div>
    </article>
  );
}
