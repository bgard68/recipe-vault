import { useEffect, useRef, useState } from 'react';
import type { Recipe } from '../types/recipe';
import { reportError } from '../utils/errors';
import { PhotoFileError, shrinkPhoto } from '../utils/shrinkPhoto';
import { PhotoNotSavedError, type PhotoChange } from './recipePhotoSave';
import { useOwnPhoto } from './useOwnPhoto';

export type RecipePhoto = ReturnType<typeof useRecipePhoto>;

/** A picture chosen in the form, and where to show it from. */
type ChosenPhoto = { kind: 'set'; jpeg: Blob; url: string } | { kind: 'remove' };

/**
 * The recipe form's own picture: the one stored with the recipe, and what the user does to it. Nothing
 * leaves the form until the recipe is saved, and then `change` says what to do.
 */
export function useRecipePhoto(initial?: Recipe | null, shrink: typeof shrinkPhoto = shrinkPhoto) {
  const { own, onOwnError } = useOwnPhoto({ id: initial?.id ?? '', photo: initial?.photo });
  const [chosen, setChosen] = useState<ChosenPhoto | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  // A picture was sent and the answer to it was lost.
  const [mayBeStored, setMayBeStored] = useState(false);
  // Counted, because a second paste has to scroll to the field again.
  const [reveals, setReveals] = useState(0);
  /** The last thing the user did here: a picture that is ready after it is no longer wanted. */
  const latest = useRef(0);
  useEffect(
    () => () => {
      latest.current += 1;
    },
    []
  );

  const url = chosen?.kind === 'set' ? chosen.url : undefined;
  useEffect(() => {
    if (!url) return;
    return () => URL.revokeObjectURL(url);
  }, [url]);

  /**
   * Makes the file the recipe's picture. The previous one stays until it is ready, and when it cannot be
   * used. `reveal` scrolls to the field, for a picture that was pasted anywhere in the form.
   */
  const choose = async (file: Blob, { reveal = false } = {}): Promise<void> => {
    const turn = ++latest.current;
    const show = () => {
      if (reveal) setReveals((n) => n + 1);
    };
    setPreparing(true);
    setError(null);
    setStatus('Preparing photo...');
    show();
    try {
      const jpeg = await shrink(file);
      if (turn !== latest.current) return;
      setChosen({ kind: 'set', jpeg, url: URL.createObjectURL(jpeg) });
      setStatus('Photo added.');
    } catch (err) {
      // Called from an event, so it catches everything: what is not about the file is a bug, which goes
      // to the console, and to the user as a picture that did not open.
      if (!(err instanceof PhotoFileError)) reportError('Prepare the photo', err);
      if (turn !== latest.current) return;
      setStatus('');
      setError((err instanceof PhotoFileError ? err : new PhotoFileError('cannot-open')).message);
    }
    setPreparing(false);
    show();
  };

  /** Says why nothing was added. */
  const refuse = (message: string) => {
    setStatus('');
    setError(message);
  };

  const remove = () => {
    latest.current += 1;
    setPreparing(false);
    setError(null);
    // Without a stored one there is nothing to tell the API, and nothing left to save.
    setChosen(initial?.photo || mayBeStored ? { kind: 'remove' } : null);
    setStatus('Photo removed.');
  };

  const isStored = chosen === null && own.status !== 'none';
  let change: PhotoChange | null = null;
  if (chosen) change = chosen.kind === 'set' ? { kind: 'set', jpeg: chosen.jpeg } : { kind: 'remove' };

  return {
    /** The recipe has a picture of its own as the form stands, shown yet or not. */
    hasPhoto: isStored || chosen?.kind === 'set',
    /** Undefined while the stored picture is loading, or when it cannot be loaded. */
    previewUrl: isStored ? own.url : url,
    previewFailed: isStored && own.status === 'failed',
    onPreviewError: onOwnError,
    preparing,
    error,
    status,
    reveals,
    /** What saving has to do; null when the picture is as it was. */
    change,
    choose,
    refuse,
    remove,
    /** Call when the recipe was saved with its picture and the form stays open: nothing is left to do. */
    noteSaved: () => {
      setChosen(null);
      setMayBeStored(false);
      setStatus('');
    },
    /** Call when saving failed: a picture that may have been stored has to be removed there as well. */
    noteFailedSave: (err: unknown) => {
      if (err instanceof PhotoNotSavedError && err.unclear) setMayBeStored(true);
    },
  };
}
