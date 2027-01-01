import { SlidersHorizontal, Trash2 } from 'lucide-react';
import type { Publication } from '../types/publicRecipe';
import type { Recipe } from '../types/recipe';
import { placesText } from '../utils/publicationMessages';
import { AskBeforeRemove } from './AskBeforeRemove';
import { PublicCover } from './PublicCover';

/** Where the focus goes once a recipe is public, and from a removed card to the next one. */
export const optionsButtonId = (recipeId: string) => `md-options-${recipeId}`;

interface PublicRecipeCardProps {
  publication: Publication;
  /** Of the owner's own recipe, for a public one without a photo. */
  category: Recipe['category'];
  /** An action runs. */
  busy: boolean;
  asking: boolean;
  onAsk: (asking: boolean) => void;
  onOptions: () => void;
  onRemove: () => void;
}

/** One of the owner's public recipes, as visitors see it. */
export function PublicRecipeCard(props: PublicRecipeCardProps) {
  const { publication, category, busy, asking, onAsk, onOptions, onRemove } = props;
  const { recipeId, title, photo, changed } = publication;
  return (
    <li className="recipe-card md-card" tabIndex={-1}>
      <PublicCover category={category} photo={photo} className="recipe-cover">
        {changed && <span className="md-badge">Old version showing</span>}
      </PublicCover>
      <div className="recipe-card-body">
        <AskBeforeRemove publication={publication} busy={busy} asking={asking} onAsk={onAsk} onRemove={onRemove}>
          {(removeButton) => (
            <>
              <h4 className="recipe-card-title">{title}</h4>
              <p className="md-place">{placesText(publication)}</p>
              <div className="md-foot">
                <button
                  id={optionsButtonId(recipeId)}
                  type="button"
                  className="md-quiet"
                  aria-label={`Options for ${title}`}
                  onClick={onOptions}
                >
                  <SlidersHorizontal size={16} aria-hidden="true" /> Options
                </button>
                <button {...removeButton} className="icon-btn" title="Remove" aria-label={`Remove ${title}`}>
                  <Trash2 size={18} aria-hidden="true" />
                </button>
              </div>
            </>
          )}
        </AskBeforeRemove>
      </div>
    </li>
  );
}
