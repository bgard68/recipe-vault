import { labelOf } from '../utils/tagChoices';

interface RecipeTagsProps {
  tags: readonly string[];
  /** Shows the recipes with this tag. Without it the tags are plain text. */
  onShowTag?: (tag: string) => void;
}

/** All tags of the open recipe. On paper the buttons look like the plain ones. */
export function RecipeTags({ tags, onShowTag }: RecipeTagsProps) {
  if (tags.length === 0) return null;
  return (
    <div className="tag-row">
      {tags.map((tag) => {
        const chip = (
          <span key={tag} className="tag-chip">
            #{tag}
          </span>
        );
        // A tag that is only a '#' names nothing to look for.
        if (!onShowTag || labelOf(tag) === '') return chip;
        return (
          <button
            key={tag}
            type="button"
            className="tag-button"
            aria-label={`Show recipes tagged ${labelOf(tag)}`}
            onClick={() => onShowTag(tag)}
          >
            {chip}
          </button>
        );
      })}
    </div>
  );
}
