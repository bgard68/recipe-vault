import { useState } from 'react';
import type { PastedRecipeResult } from '../types/pastedRecipe';
import { reportError } from '../utils/errors';
import { draftToFormFields, type DraftFields, type NotFromDraft } from '../utils/pastedDraft';
import { PASTE_LIMITS } from '../utils/pastedLimits';

export type ParsePastedRecipe = (input: string) => PastedRecipeResult;

export interface PasteRecipeOptions {
  parse: ParsePastedRecipe;
  /** The names of the fields where these values would replace something the user entered. */
  overwrittenBy: (draft: DraftFields) => string[];
  /** What the form would show beside these values without it coming from the recipe. */
  notFrom: (draft: DraftFields) => NotFromDraft;
  /** Puts the values into the form. Nothing is saved. */
  onFill: (draft: DraftFields) => void;
}

// Every UTF-16 unit is at least one UTF-8 byte, so an over-long string is refused without
// encoding it first.
const isTooBig = (text: string) =>
  text.length > PASTE_LIMITS.inputBytes ||
  new TextEncoder().encode(text).length > PASTE_LIMITS.inputBytes;

/** Whether the text is one web address and nothing else, with or without its https://. */
const isOnlyLink = (text: string) =>
  /^(?:https?:\/\/\S+|[\w.-]+\.[a-z]{2,}(?:[/?#]\S*)?)$/i.test(text.trim());

/** 'a', 'a and b' or 'a, b and c'. */
const inWords = (names: string[]) =>
  [names.slice(0, -1).join(', '), names[names.length - 1]].filter(Boolean).join(' and ');

/** A note each for default values and for kept lists, only when there are any. */
function notFromRecipeNotes({ defaultChoices, defaultNumbers, keptLists }: NotFromDraft): string[] {
  const notes: string[] = [];
  const defaults = [...defaultChoices, ...defaultNumbers];
  if (defaults.length > 0) {
    const what = defaultChoices.length > 0 ? 'value' : 'number';
    const check =
      defaults.length === 1
        ? `The ${what} in the form is not from the recipe, so please check it.`
        : `The ${what}s in the form are not from the recipe, so please check them.`;
    notes.push(`Not found in the recipe: ${inWords(defaults)}. ${check}`);
  }
  if (keptLists.length > 0) {
    // "None were found", not "it has none": the parser can miss a list under an unusual heading.
    notes.push(
      `The ${inWords(keptLists)} already in the form were kept, because none were found in the pasted recipe.`
    );
  }
  return notes;
}

type ReadPaste =
  | { ok: true; draft: DraftFields; warnings: string[] }
  | { ok: false; message: string };

/** The text as form values; a parser that throws, or a draft it got wrong, is a failure too. */
function readPaste(parse: ParsePastedRecipe, text: string): ReadPaste {
  try {
    const result = parse(text);
    if (!result.ok) {
      if (!isOnlyLink(text)) return result;
      return {
        ok: false,
        message: "No recipe was found. A link on its own won't work: paste the recipe's text instead.",
      };
    }
    const draft = draftToFormFields(result.draft);
    if (Object.keys(draft).length === 0) {
      return { ok: false, message: 'No recipe was found in that text.' };
    }
    return { ok: true, draft, warnings: result.warnings };
  } catch (err) {
    // Only the kind of error is logged, not the error itself: its message and stack can quote
    // the pasted text (JSON.parse's do).
    const kind = err instanceof Error ? err.constructor.name : typeof err;
    reportError('Read pasted recipe', new Error(`Reading the recipe threw ${kind}.`));
    return {
      ok: false,
      message: 'Something went wrong reading that recipe. Your text is still here, and the form was not changed.',
    };
  }
}

/**
 * The "Paste a recipe" box: whether it is open, its text, and what the last attempt gave. The
 * text is dropped as soon as it has been used or cancelled, and kept after a failure so the
 * user can correct it.
 */
export function usePasteRecipe({
  parse,
  overwrittenBy,
  notFrom,
  onFill,
}: PasteRecipeOptions) {
  const [isOpen, setIsOpen] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  // The notes from the last successful fill; null when there is nothing to announce.
  const [filledNotes, setFilledNotes] = useState<string[] | null>(null);

  const close = () => {
    setIsOpen(false);
    setText('');
    setError(null);
  };

  const open = () => {
    setFilledNotes(null);
    setIsOpen(true);
  };

  /** Call once what these notes are about is saved. Those of a later paste stay. */
  const forgetNotes = (notes: string[] | null) => setFilledNotes((now) => (now === notes ? null : now));

  const changeText = (value: string) => {
    setText(value);
    setError(null);
  };

  /** Fills the form from the text. Returns false when it could not be read. */
  const fill = (): boolean => {
    const fail = (message: string) => {
      setError(message);
      return false;
    };
    if (!text.trim()) return fail('Paste a recipe first.');
    if (isTooBig(text)) {
      return fail('That is more than 2 MB of text. Paste only the part with the recipe.');
    }

    const result = readPaste(parse, text);
    if (!result.ok) return fail(result.message);

    setError(null);
    const overwritten = overwrittenBy(result.draft);
    if (
      overwritten.length > 0 &&
      !window.confirm(`Replace what you have already entered (${overwritten.join(', ')}) with the pasted recipe?`)
    ) {
      return true;
    }
    close();
    setFilledNotes([...notFromRecipeNotes(notFrom(result.draft)), ...result.warnings]);
    onFill(result.draft);
    return true;
  };

  return {
    isOpen,
    open,
    close,
    text,
    /** Closing the form would lose this text, so it asks first. */
    hasText: text.trim() !== '',
    changeText,
    error,
    filledNotes,
    forgetNotes,
    fill,
  };
}

export type PasteRecipeBox = ReturnType<typeof usePasteRecipe>;
