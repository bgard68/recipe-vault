import { useEffect, useId, useRef } from 'react';
import { tagsFrom } from '../utils/buildRecipeInput';
import { RECIPE_LIMITS } from '../utils/pastedLimits';
import { HolidayTags } from './HolidayTags';

interface RecipeTagsFieldProps {
  value: string;
  onChange: (value: string) => void;
}

/** Why these tags cannot be saved, or null. The API would keep the first ones and drop the rest unsaid. */
function tooManyTags(value: string): string | null {
  const extra = tagsFrom(value).length - RECIPE_LIMITS.MaxTags;
  return extra > 0 ? `A recipe can have ${RECIPE_LIMITS.MaxTags} tags at most. Remove ${extra} to save it.` : null;
}

/**
 * The recipe form's tag field, with a message under it while it holds too many tags. The browser
 * gets the message too: it then holds back Save and goes to the field, as for the empty title.
 * Below that are the holidays, which are tags to add with one tap.
 */
export function RecipeTagsField({ value, onChange }: RecipeTagsFieldProps) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const error = tooManyTags(value);
  useEffect(() => {
    inputRef.current?.setCustomValidity(error ?? '');
  }, [error]);

  return (
    <div className="field span-2">
      {/* Not around the input, as in RecipeLinkField: the message would be in its name. */}
      <label htmlFor={id}>Tags (comma-separated)</label>
      <input
        ref={inputRef}
        id={id}
        name="tags"
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="weeknight, vegetarian, one-pan"
        aria-invalid={error !== null}
        aria-describedby={error ? `${id}-error` : undefined}
      />
      {error && (
        <span id={`${id}-error`} className="form-error" role="alert">
          {error}
        </span>
      )}
      <HolidayTags value={value} onChange={onChange} />
    </div>
  );
}
