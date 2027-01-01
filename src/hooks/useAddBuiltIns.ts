import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { captureApiSession, getCurrentSession } from '../api/authSessionStore';
import { newIdempotencyKey } from '../api/idempotencyKey';
import { importRecipes } from '../api/recipesApi';
import type { RecipeVersions } from '../api/recipeVersions';
import { DEMO_RECIPES } from '../data/demoRecipes';
import type { BuiltInChange, BuiltInLink } from '../types/publicRecipe';
import type { Recipe, StorageMode } from '../types/recipe';
import {
  asNewRecipe,
  builtInPhoto,
  copiedText,
  copiesWithoutPhoto,
  photosForSaved,
  titleKey,
  withoutCopy,
  type PhotoWanted,
} from '../utils/builtInRecipes';
import { ApiError, isDomException, reportError, requestErrorMessage } from '../utils/errors';
import { mayHaveBeenSaved, sentence } from '../utils/importMessage';
import type { PhotoToAdd } from '../utils/importPhotos';
import { halve, importEntries, planImport, type ImportChunk } from '../utils/importPlan';
import { stopsPhotosToo } from '../utils/photoTransfers';
import type { RecipeChanges } from '../utils/recipeChanges';
import { withSavedFirst } from '../utils/recipeList';
import { KEYS_LAST_MS } from '../utils/unfinishedImports';
import { trackAbortableWrite, trackWrite } from '../utils/writesInFlight';
import { useChangedSince } from './useChangedSince';
import { useCopiedPhotos } from './useCopiedPhotos';
import { useImportPhotos, type ImportRun } from './useImportPhotos';
import type { useRecipes } from './useRecipes';

export type ReadForRefresh = ReturnType<typeof useRecipes>['readForRefresh'];

interface UseAddBuiltInsOptions {
  recipes: Recipe[];
  storageMode: StorageMode;
  setRecipes: Dispatch<SetStateAction<Recipe[]>>;
  versions: RecipeVersions;
  /** What this tab is changing. Asked for only after a render. */
  changes: () => RecipeChanges;
  /** Shows the owner what is going on, and how it ended. */
  say: (text: string) => void;
  /** Reads the owner's recipes again: this device's list can be old. */
  readForRefresh: ReadForRefresh;
  /** Which of the owner's recipes are copies, as far as that is known. */
  links?: readonly BuiltInLink[];
  /** Replaceable for tests, which have no canvas. */
  readPhoto?: typeof builtInPhoto;
  /** Gets the new copies as soon as they are saved, and once more with the photos they were given. */
  onCopies?: (copies: readonly CopiedBuiltIn[]) => void;
}

/** A copy just made of one of the app's recipes. */
export type CopiedBuiltIn = BuiltInChange & { recipeId: string };

/** One import request. Sent again after an unclear answer, it is the same one, so nothing is saved twice. */
interface Request {
  chunk: ImportChunk;
  key: string;
  startedAt: number;
}

/** The photos being sent: how many recipes they belong to, and how many of those had to be copied first. */
interface PhotoWork {
  copied: number;
  photosOfCopied: number;
  photos: number;
}

/** How far it is, once there is more than one to do. The photos of the copied recipes are sent first. */
function progressText({ copied, photosOfCopied, photos }: PhotoWork, done: number): string | null {
  if (copied === 0) return photos > 1 ? `Adding photo ${Math.min(done + 1, photos)} of ${photos}…` : null;
  return copied > 1 ? `Copying ${Math.min(copied - photosOfCopied + done + 1, copied)} of ${copied}…` : null;
}

/** Which of the app's recipes each of these, just saved, is a copy of. */
const copiesIn = (saved: readonly Recipe[]): CopiedBuiltIn[] =>
  saved.flatMap(({ id, title }) => {
    const builtIn = DEMO_RECIPES.find((one) => titleKey(one.title) === titleKey(title));
    return builtIn ? [{ builtInId: builtIn.id, recipeId: id }] : [];
  });

const newRequest = (chunk: ImportChunk): Request => ({ chunk, key: newIdempotencyKey(), startedAt: Date.now() });

/**
 * Copies recipes that come with the app into the owner's own list, with their photos, by the same
 * requests as an import. What is missing is worked out anew at each press, from the recipes as they are
 * stored then and from the requests that may have been saved although their answer was lost.
 */
export function useAddBuiltIns({
  recipes,
  storageMode,
  setRecipes,
  versions,
  changes,
  say,
  readForRefresh,
  links = [],
  readPhoto = builtInPhoto,
  onCopies,
}: UseAddBuiltInsOptions) {
  /** What to say in place of the message about the photos, when nothing at all went wrong. */
  const allDone = useRef<string | null>(null);
  const [adding, setAdding] = useState(false);
  const copiedPhotos = useCopiedPhotos({ adding, onCopies });
  const changedSince = useChangedSince(changes);
  const listed = useRef(recipes);
  useEffect(() => {
    listed.current = recipes;
  }, [recipes]);
  const { view, ...photos } = useImportPhotos({
    storageMode,
    notify: (message) => say(allDone.current ?? (message || 'No photo was missing any more, so none was added.')),
    setRecipes,
    versions,
    // The owner may have given a copy a photo of their own while the others were being sent, or be sending it
    // now. Any other change leaves the copy out as well; the next press adds its photo.
    isWanted: (recipeId) =>
      !changedSince.has(recipeId) && !listed.current.some(({ id, photo }) => id === recipeId && photo),
    onUploaded: copiedPhotos.uploaded,
  });
  const [work, setWork] = useState<PhotoWork | null>(null);
  const run = useRef<ImportRun | null>(null);
  /** Requests that may have been saved. */
  const unclear = useRef<Request[]>([]);

  // As in useImportExport: once the session ends, the run is let go and nothing more is sent.
  useEffect(() => {
    if (!run.current || run.current.isCurrent()) return;
    run.current.controller.abort();
    run.current = null;
    copiedPhotos.forget();
    setAdding(false);
  });
  useEffect(() => () => run.current?.controller.abort(), []);

  // An import asks in a window what to do about photos that failed. Here they stay counted as missing, and
  // the next press tries them again, so saying it is enough.
  useEffect(() => {
    if (view?.step !== 'missing') return;
    say(view.message);
    photos.close();
  });

  /** The recipes as they are stored now, once those new to this list are on it. Null, and said, without them. */
  const readMine = async ({ isCurrent }: ImportRun): Promise<Recipe[] | null> => {
    let stored: Recipe[] | null = null;
    const result = await readForRefresh(
      (read, seen) => {
        stored = read.recipes;
        const isNew = read.recipes.filter(({ id }) => !seen.has(id));
        versions.recordEach(isNew, read.etags);
        // Only adds, as useRecipes' refreshRecipes does, so nothing this tab is changing is undone.
        setRecipes((prev) => {
          const ids = new Set(prev.map(({ id }) => id));
          return [...prev, ...isNew.filter(({ id }) => !ids.has(id))];
        });
      },
      async (read) => read
    );
    if (!isCurrent()) return null;
    if (result.outcome === 'done') return stored;
    say(
      result.outcome === 'failed'
        ? `Your recipes could not be read again, so nothing was copied. ${sentence(requestErrorMessage(result.error, 'Something went wrong'))}`
        : 'Your recipes are being loaded, so nothing was copied. Press again in a moment.'
    );
    return null;
  };

  const forget = (request: Request) => {
    unclear.current = unclear.current.filter((one) => one !== request);
  };

  /**
   * The requests that add `wanted`: first those begun earlier, unchanged, then new ones for the rest.
   * One is saved as a whole or not at all, so with any of its recipes stored by now it is done with.
   */
  const requestsFor = (wanted: readonly Recipe[], stored: readonly Recipe[]) => {
    const have = new Set(stored.map(({ title }) => titleKey(title)));
    unclear.current = unclear.current.filter(
      ({ chunk, startedAt }) =>
        Date.now() - startedAt < KEYS_LAST_MS && !chunk.some(({ title }) => have.has(titleKey(title)))
    );
    const titles = new Set(wanted.map(({ title }) => titleKey(title)));
    const begun = unclear.current.filter(({ chunk }) => chunk.some(({ title }) => titles.has(titleKey(title))));
    const covered = new Set(begun.flatMap(({ chunk }) => chunk.map(({ title }) => titleKey(title))));
    const rest = wanted.filter(({ title }) => !covered.has(titleKey(title)));
    return [...begun, ...planImport(importEntries(rest.map(asNewRecipe))).chunks.map(newRequest)];
  };

  /** Null when the session ended: the result is then nobody's to see. */
  const sendRecipes = async (queue: Request[], { isCurrent, controller }: ImportRun) => {
    const added: Recipe[] = [];
    for (let request = queue.shift(); request; request = queue.shift()) {
      const { chunk, key } = request;
      try {
        const saved = await trackAbortableWrite(getCurrentSession()?.userId, isCurrent, () =>
          importRecipes(chunk.map(({ recipe }) => recipe), storageMode, () => key, controller.signal)
        );
        if (!isCurrent()) return null;
        forget(request);
        versions.recordEach(saved.recipes, saved.etags);
        setRecipes((prev) => withSavedFirst(prev, saved.recipes));
        added.push(...saved.recipes);
        const copies = copiesIn(saved.recipes);
        if (copies.length > 0) onCopies?.(copies);
      } catch (error) {
        // Stopped because the session or the page is gone, which is not an error to report.
        if (controller.signal.aborted && isDomException(error, 'AbortError')) return null;
        reportError('Add the built-in recipes', error);
        if (!isCurrent()) return null;
        forget(request);
        // Too much for the server to store in one step: nothing was saved, so send it as two halves.
        if (error instanceof ApiError && error.status === 413 && chunk.length > 1) {
          queue.unshift(...halve(chunk).map(newRequest));
          continue;
        }
        if (mayHaveBeenSaved(error)) unclear.current.push(request);
        return { added, failure: error };
      }
    }
    return { added, failure: null };
  };

  /** Reads the app's photos and sends them, after `text`, which says what became of the recipes. */
  const addPhotos = async (wanted: readonly PhotoWanted[], text: string, mine: ImportRun) => {
    const { signal } = mine.controller;
    const toAdd: PhotoToAdd[] = [];
    const unread: string[] = [];
    for (const { recipe, builtIn } of wanted) {
      try {
        toAdd.push({ recipeId: recipe.id, title: recipe.title, data: await readPhoto(builtIn, signal) });
      } catch (err) {
        // Nobody waits for it any more.
        if (signal.aborted || !mine.isCurrent()) return;
        // Named at the end with the others that were not added. The next press tries it again.
        reportError('Read the photo of a built-in recipe', err);
        unread.push(recipe.title);
      }
      if (signal.aborted || !mine.isCurrent()) return;
    }
    copiedPhotos.expect(new Map(wanted.map(({ recipe, builtIn }) => [recipe.id, builtIn.id])));
    const start = { recipesText: text || null, added: 0, failed: [], unmatched: unread, unusable: 0 };
    await photos.add(toAdd, start, mine);
  };

  /** One run at a time: a second press while it goes on does nothing. */
  const startRun = async (work: (mine: ImportRun) => Promise<void>) => {
    if (run.current) return;
    const mine: ImportRun = { isCurrent: captureApiSession(), controller: new AbortController() };
    run.current = mine;
    changedSince.start();
    try {
      setAdding(true);
      // The whole run counts as one write, or a delete of all recipes could start between two requests.
      await trackWrite(getCurrentSession()?.userId, () => work(mine));
    } catch (err) {
      reportError('Add the built-in recipes', err);
      if (mine.isCurrent()) say(sentence(requestErrorMessage(err, 'Something went wrong')));
    } finally {
      if (!mine.isCurrent()) copiedPhotos.forget();
      if (run.current === mine) {
        run.current = null;
        setAdding(false);
      }
    }
  };

  /** `only`: one built-in recipe. Without it, every one that is missing, and every photo that is. */
  const add = (only?: Recipe) =>
    startRun(async (mine) => {
      say('');
      const stored = await readMine(mine);
      if (!stored) return;
      // This tab's list too: a long read can miss a recipe that is being edited elsewhere.
      const known = [...stored, ...listed.current];
      const missing = withoutCopy(known, links).filter(({ id }) => !only || id === only.id);
      // Not where this tab has added a photo since the read.
      const withPhoto = new Set(listed.current.filter(({ photo }) => photo).map(({ id }) => id));
      const older = only ? [] : copiesWithoutPhoto(stored).filter(({ recipe }) => !withPhoto.has(recipe.id));
      if (missing.length === 0 && older.length === 0) {
        say('Nothing was missing, so nothing was copied.');
        return;
      }
      if (missing.length > 0) say(missing.length === 1 ? `Copying "${missing[0].title}"…` : `Copying ${missing.length} recipes…`);
      else say(older.length === 1 ? 'Adding 1 photo…' : `Adding ${older.length} photos…`);
      let text = '';
      let wanted = older;
      allDone.current = null;
      setWork({ copied: 0, photosOfCopied: 0, photos: older.length });
      if (missing.length > 0) {
        const sent = await sendRecipes(requestsFor(missing, known), mine);
        if (!sent) return;
        text = copiedText(sent.added, missing, sent.failure);
        if (sent.failure === null) allDone.current = text;
        // With the service out of reach, each photo would only fail as slowly.
        const hopeless = sent.failure !== null && stopsPhotosToo(sent.failure);
        const photosOfCopied = photosForSaved(sent.added);
        wanted = hopeless ? [] : [...photosOfCopied, ...older];
        setWork({ copied: sent.added.length, photosOfCopied: photosOfCopied.length, photos: wanted.length });
      }
      await addPhotos(wanted, text, mine);
    });

  return {
    adding,
    /** How far it is, while photos are being sent. */
    progress: view?.step === 'adding' && work ? progressText(work, view.done) : null,
    add,
    /** After all recipes were deleted, adding them again is a new action. */
    forgetSubmissions: () => {
      unclear.current = [];
    },
  };
}
