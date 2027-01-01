import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { getCurrentSession } from '../api/authSessionStore';
import { putPhoto } from '../api/photosApi';
import type { RecipeVersions } from '../api/recipeVersions';
import type { Recipe, StorageMode } from '../types/recipe';
import { anySignal } from '../utils/anySignal';
import { photoFromBase64 } from '../utils/backupPhotos';
import { mayHaveBeenSaved } from '../utils/importMessage';
import { SessionChangedError } from '../utils/errors';
import type { PhotoToAdd } from '../utils/importPhotos';
import { importedPhotosMessage } from '../utils/photoMessages';
import { sendPhotos, type FailedPhoto } from '../utils/photoTransfers';
import { shrinkPhoto } from '../utils/shrinkPhoto';
import { trackAbortableWrite } from '../utils/writesInFlight';
import { useLeaveWarning } from './useLeaveWarning';

interface UseImportPhotosOptions {
  storageMode: StorageMode;
  notify: (message: string) => void;
  setRecipes: Dispatch<SetStateAction<Recipe[]>>;
  versions: RecipeVersions;
  /** Asked just before each picture is sent. One that is not wanted any more is left out, which is no failure. */
  isWanted?: (recipeId: string) => boolean;
  /** Gets each recipe as the API answers the upload of its picture. */
  onUploaded?: (recipe: Recipe) => void;
}

/** The import in progress: the session it belongs to, and how to stop it. */
export interface ImportRun {
  isCurrent: () => boolean;
  controller: AbortController;
}

/** What an import knows about its pictures so far. */
export interface PhotoProgress {
  /** What became of the recipes; null when the file brought only pictures. */
  recipesText: string | null;
  added: number;
  failed: readonly FailedPhoto[];
  /** Titles of recipes that were saved, but not certainly as which one, so their picture was not sent. */
  unmatched: readonly string[];
  /** Pictures of the file left out because something about them is wrong. */
  unusable: number;
}

/** What the dialog shows; ImportPhotosDialog renders it. */
export type ImportPhotosView =
  | { step: 'adding'; done: number; total: number }
  | { step: 'missing'; message: string; canRetry: boolean };

/** What useImportExport gives ImportPhotosDialog. */
export interface ImportPhotosState {
  view: ImportPhotosView | null;
  retry: () => Promise<void>;
  stop: () => void;
  close: () => void;
}

/** Adds the pictures of a backup, one at a time, once its recipes are in. */
export function useImportPhotos({
  storageMode,
  notify,
  setRecipes,
  versions,
  isWanted = () => true,
  onUploaded,
}: UseImportPhotosOptions) {
  const [view, setView] = useState<ImportPhotosView | null>(null);
  /** What "Try again" goes on with, and the session it belongs to. */
  const left = useRef<{ progress: PhotoProgress; isCurrent: () => boolean } | null>(null);
  const stopper = useRef<AbortController | null>(null);
  useLeaveWarning(view?.step === 'adding');

  const close = () => {
    left.current = null;
    setView(null);
  };

  // The dialog names the last person's recipes: it goes when their session ends, as in useImportExport,
  // which also aborts the run.
  useEffect(() => {
    if (left.current && !left.current.isCurrent()) close();
  });

  const addOne = async (
    { recipeId, data }: PhotoToAdd,
    isCurrent: () => boolean,
    signal: AbortSignal
  ): Promise<'leftOut' | void> => {
    const file = photoFromBase64(data);
    // The API checks what an account is sent and cleans it. In the demo nothing does, so there the
    // picture is drawn anew, and only its pixels are kept.
    const jpeg = storageMode === 'browser-local' ? await shrinkPhoto(file) : file;
    signal.throwIfAborted();
    // The abort only follows once the app has rendered the change of session. putPhoto sends as whoever
    // is signed in now, and the sample recipes have the same ids in every account.
    if (!isCurrent()) throw new SessionChangedError(false);
    if (!isWanted(recipeId)) return 'leftOut';
    try {
      const { recipe, etag } = await trackAbortableWrite(getCurrentSession()?.userId, isCurrent, () =>
        putPhoto(recipeId, jpeg, signal)
      );
      if (!isCurrent()) return;
      versions.set(recipe.id, etag);
      setRecipes((prev) => prev.map((r) => (r.id === recipe.id ? recipe : r)));
      onUploaded?.(recipe);
    } catch (err) {
      // It may have been saved all the same, and then the recipe has a new version: with the old one,
      // the next change to the recipe would be refused.
      if (isCurrent() && (signal.aborted || mayHaveBeenSaved(err))) versions.delete(recipeId);
      throw err;
    }
  };

  /** Shows how the import ended: in passing when everything is in, else in a dialog that stays. */
  const finish = (progress: PhotoProgress, stoppedBy: unknown, isCurrent: () => boolean) => {
    const { recipesText, added, failed, unmatched, unusable } = progress;
    const notAdded = [...unmatched, ...failed.map(({ photo }) => photo.title)];
    const message = importedPhotosMessage({ recipesText, added, notAdded, unusable, stoppedBy });
    if (notAdded.length === 0 && unusable === 0) {
      close();
      notify(message);
      return;
    }
    left.current = { progress, isCurrent };
    setView({ step: 'missing', message, canRetry: failed.some(({ mayWorkLater }) => mayWorkLater) });
  };

  /** Adds `photos`, on top of what `progress` says is done, and shows the result. */
  const add = async (photos: readonly PhotoToAdd[], progress: PhotoProgress, { isCurrent, controller }: ImportRun) => {
    if (photos.length === 0) {
      finish(progress, null, isCurrent);
      return;
    }
    const total = photos.length;
    const stop = new AbortController();
    stopper.current = stop;
    left.current = { progress, isCurrent };
    setView({ step: 'adding', done: 0, total });
    const signal = anySignal([controller.signal, stop.signal]);
    const sent = await sendPhotos(photos, (photo) => addOne(photo, isCurrent, signal), {
      signal,
      onProgress: (done) => {
        if (isCurrent()) setView({ step: 'adding', done, total });
      },
    });
    // The session or the page is gone: the result is nobody's to see.
    if (controller.signal.aborted || !isCurrent()) return;
    const failed = [...progress.failed, ...sent.failed];
    finish({ ...progress, added: progress.added + sent.added, failed }, sent.stoppedBy, isCurrent);
  };

  /** Sends those that may work now again; those that were refused stay in the message. */
  const retry = async (run: ImportRun) => {
    if (!left.current) return;
    const { progress } = left.current;
    const again = progress.failed.filter(({ mayWorkLater }) => mayWorkLater).map(({ photo }) => photo);
    await add(again, { ...progress, failed: progress.failed.filter(({ mayWorkLater }) => !mayWorkLater) }, run);
  };

  const stop = () => stopper.current?.abort();

  return { view, add, retry, stop, close };
}
