import { Star } from 'lucide-react';
import type { ReactNode } from 'react';
import {
  RECIPE_CATEGORIES,
  RECIPE_DIFFICULTIES,
  type RecipeCategory,
  type RecipeDifficulty,
} from '../types/recipe';
import type { LinkErrors, LinkField } from '../hooks/useLinkErrors';
import type { RecipeFormDetails, SetRecipeFormField } from '../hooks/useRecipeFormState';
import { RecipeLinkField } from './RecipeLinkField';
import { RecipeTagsField } from './RecipeTagsField';

interface RecipeFormDetailsFieldsProps {
  details: RecipeFormDetails;
  setField: SetRecipeFormField;
  linkErrors: LinkErrors;
  /** Called when a link is changed, so its message goes away. */
  clearLinkError: (field: LinkField) => void;
  /** The Photo field, between the tags and the links. */
  photoField: ReactNode;
  /** The recipe has a picture of its own, which is shown and not its Photo URL. */
  hasOwnPhoto: boolean;
  /** The user's own tags, for the tag box to offer. */
  knownTags: readonly string[];
}

/**
 * The recipe form's single-value fields: title, description, category, difficulty, times,
 * servings, rating, tags, links and the favorite box. The photo, which has its place among them, the
 * ingredient and step lists and the notes are separate.
 */
export function RecipeFormDetailsFields({
  details,
  setField,
  linkErrors,
  clearLinkError,
  photoField,
  hasOwnPhoto,
  knownTags,
}: RecipeFormDetailsFieldsProps) {
  const { rating } = details;
  const setLink = (field: LinkField, value: string) => {
    setField(field, value);
    clearLinkError(field);
  };
  return (
    <>
      <div className="form-grid">
        <label className="field span-2">
          <span>Title *</span>
          <input
            name="title"
            type="text"
            value={details.title}
            onChange={(e) => setField('title', e.target.value)}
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
            value={details.description}
            onChange={(e) => setField('description', e.target.value)}
            placeholder="Crispy edges, fluffy centers, tossed with garlic and fresh herbs."
          />
        </label>

        <label className="field">
          <span>Category</span>
          <select
            name="category"
            value={details.category}
            onChange={(e) => setField('category', e.target.value as RecipeCategory)}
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
            value={details.difficulty}
            onChange={(e) => setField('difficulty', e.target.value as RecipeDifficulty)}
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
            value={details.prepTime}
            onChange={(e) => setField('prepTime', e.target.value)}
          />
        </label>

        <label className="field">
          <span>Cook (min)</span>
          <input
            name="cookTime"
            type="number"
            min={0}
            value={details.cookTime}
            onChange={(e) => setField('cookTime', e.target.value)}
          />
        </label>

        <label className="field">
          <span>Servings</span>
          <input
            name="servings"
            type="number"
            min={1}
            value={details.servings}
            onChange={(e) => setField('servings', e.target.value)}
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
                aria-pressed={star === rating}
                onClick={() => setField('rating', star === rating ? 0 : star)}
              >
                <Star size={18} fill={star <= rating ? 'currentColor' : 'none'} />
              </button>
            ))}
          </div>
        </div>

        <RecipeTagsField
          value={details.tagsInput}
          onChange={(value) => setField('tagsInput', value)}
          knownTags={knownTags}
        />

        {photoField}

        <RecipeLinkField
          name="imageUrl"
          label="Photo URL (optional)"
          placeholder="https://example.com/photo.jpg"
          value={details.imageUrl}
          onChange={(value) => setLink('imageUrl', value)}
          error={linkErrors.imageUrl}
          note={hasOwnPhoto && details.imageUrl.trim() ? 'Your photo is shown instead of this link.' : undefined}
        />

        <RecipeLinkField
          name="sourceUrl"
          label="Source URL (optional)"
          placeholder="https://example.com/original-recipe"
          value={details.sourceUrl}
          onChange={(value) => setLink('sourceUrl', value)}
          error={linkErrors.sourceUrl}
        />
      </div>

      <label className="checkbox-inline">
        <input
          name="favorite"
          type="checkbox"
          checked={details.favorite}
          onChange={(e) => setField('favorite', e.target.checked)}
        />
        <span>Mark as favorite</span>
      </label>
    </>
  );
}
