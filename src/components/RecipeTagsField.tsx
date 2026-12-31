import { useEffect, useId, useRef, type FocusEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { useTagBox } from '../hooks/useTagBox';
import '../tagsField.css';
import { tagsFrom } from '../utils/buildRecipeInput';
import { RECIPE_LIMITS } from '../utils/pastedLimits';
import { ChipBox } from './ChipBox';
import { tagGroups, tagName } from './tagBoxChoices';

interface RecipeTagsFieldProps {
  value: string;
  onChange: (value: string) => void;
  /** The user's own tags, to choose from. */
  knownTags: readonly string[];
}

/** Safari ends a composed word before its Enter arrives, which then has only this old code. */
const COMPOSING_KEY_CODE = 229;

/** Why these tags cannot be saved, or null. The API would keep the first ones and drop the rest unsaid. */
function tooManyTags(value: string): string | null {
  const extra = tagsFrom(value).length - RECIPE_LIMITS.MaxTags;
  return extra > 0 ? `A recipe can have ${RECIPE_LIMITS.MaxTags} tags at most. Remove ${extra} to save it.` : null;
}

/**
 * The recipe form's tags: the box of the search bar, with the picked tags in it and the matching ones
 * under it. There is a message while there are too many tags. The browser gets the message too: it
 * then holds back Save and goes to the field, as for the empty title.
 */
export function RecipeTagsField({ value, onChange, knownTags }: RecipeTagsFieldProps) {
  const id = useId();
  const areaRef = useRef<HTMLDivElement>(null);
  const { picked, text, message, add, addText, changeText, remove } = useTagBox({ value, onChange, knownTags });
  const error = tooManyTags(value);
  useEffect(() => {
    areaRef.current?.querySelector('input')?.setCustomValidity(error ?? '');
  }, [error]);

  // The panel hangs over the part of the form below, which may be scrolled out of view.
  useEffect(() => {
    const panel = text && areaRef.current?.querySelector('.filter-panel');
    if (!panel) return;
    panel.scrollIntoView({ block: 'nearest' });
    // Where there is no room for both, the text being typed counts more.
    areaRef.current?.querySelector('input')?.scrollIntoView({ block: 'nearest' });
  }, [text]);

  // A press on a chip or a choice keeps the focus where it is: leaving the field adds what is typed.
  const onMouseDown = (e: MouseEvent) => {
    if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
  };

  const onBlur = (e: FocusEvent) => {
    if (e.currentTarget.contains(e.relatedTarget)) return;
    // Another window or tab was opened, and this field has focus again when the user comes back.
    if (document.activeElement === e.target) return;
    addText();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    // Never submits the form. On a chip or a choice, Enter presses it.
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault();
    // It closed the panel, or ended a word being composed. The form would close too (useDialogEscape).
    if (e.key === 'Escape' && (e.defaultPrevented || e.nativeEvent.isComposing)) e.stopPropagation();
  };

  return (
    <div className="tags-field">
      <label htmlFor={id}>Tags</label>
      <div ref={areaRef} onMouseDown={onMouseDown} onBlur={onBlur} onKeyDown={onKeyDown}>
        <ChipBox
          chips={picked.map((tag) => ({
            key: tag,
            name: tagName(tag),
            removeLabel: `Remove ${tag}`,
            remove: () => remove(tag),
          }))}
          text={text}
          onTextChange={changeText}
          groups={tagGroups(text, picked, knownTags, add)}
          onPick={(choice) => choice.toggle()}
          onEnter={(e) => {
            if (e.keyCode === COMPOSING_KEY_CODE) return false;
            addText();
            return true;
          }}
          labels={{ box: 'Chosen tags', panel: 'Matching tags', clear: 'Clear typed text' }}
          field={{
            id,
            name: 'tags',
            type: 'text',
            autoCapitalize: 'none',
            // Phones would show "Next" there, which goes to the next field.
            enterKeyHint: 'enter',
            onCompositionEnd: (e) => changeText(e.currentTarget.value, false),
            'aria-invalid': error !== null,
            'aria-describedby': error ? `${id}-error ${id}-hint` : `${id}-hint`,
          }}
        >
          {error && (
            <span id={`${id}-error`} className="form-error" role="alert">
              {error}
            </span>
          )}
          <span className="sr-only" aria-live="polite">
            {message}
          </span>
        </ChipBox>
      </div>
      <span id={`${id}-hint`} className="muted-small">
        Type a tag or a holiday, like Christmas.
      </span>
    </div>
  );
}
