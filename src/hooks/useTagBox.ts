import { useState } from 'react';
import { tagsFrom } from '../utils/buildRecipeInput';
import { isSameTag, withoutHash, withTyped } from '../utils/typedTags';

interface TagBoxOptions {
  /** All tags as the form holds them: one text, with commas between them. */
  value: string;
  onChange: (value: string) => void;
  knownTags: readonly string[];
}

/** The picked tags and the text after them, and the value they were put together to. */
interface Typing {
  picked: string[];
  text: string;
  value: string;
}

/**
 * The recipe form's tag box: which tags are picked, and the text typed after them. The form's value
 * always has the typed text in it as one more tag, so the tag limit, the question about unsaved
 * changes and Save count it before it is added. Only this hook knows which part is still text, and
 * only for the value it made: a value from elsewhere, such as a pasted recipe, is all picked tags.
 */
export function useTagBox({ value, onChange, knownTags }: TagBoxOptions) {
  const [typing, setTyping] = useState<Typing | null>(null);
  /** What was added or removed last, to be read out. */
  const [message, setMessage] = useState('');
  const { picked, text } = typing?.value === value ? typing : { picked: tagsFrom(value), text: '' };

  const update = (nextPicked: string[], nextText: string) => {
    const nextValue = withTyped(nextPicked, nextText, knownTags).join(', ');
    setTyping({ picked: nextPicked, text: nextText, value: nextValue });
    if (nextValue !== value) onChange(nextValue);
  };

  /** Adds the tags in `typed`, and leaves `rest` in the field. */
  const add = (typed: string, rest = '') => {
    const next = withTyped(picked, typed, knownTags);
    const added = next.slice(picked.length);
    update(next, rest);
    if (added.length > 0) setMessage(`Added ${added.join(', ')}.`);
    else if (tagsFrom(typed).some(withoutHash)) setMessage(`${typed.trim()} is already added.`);
  };

  return {
    picked,
    text,
    message,
    add,
    /** Adds what is typed, if anything. */
    addText: () => {
      if (text !== '') add(text);
    },
    /** A comma ends a tag, but not inside a word that the keyboard is still putting together. */
    changeText: (typed: string, isComposing: boolean) => {
      const comma = isComposing ? -1 : typed.lastIndexOf(',');
      if (comma < 0) update(picked, typed);
      else add(typed.slice(0, comma), typed.slice(comma + 1).trimStart());
    },
    /** Takes the tag out, in every spelling it is there in. */
    remove: (tag: string) => {
      update(
        picked.filter((other) => !isSameTag(other, tag)),
        text
      );
      setMessage(`Removed ${tag}.`);
    },
  };
}
