import { useEffect, useRef, useState } from 'react';
import { captureApiSession } from '../api/authSessionStore';
import { getRecipe } from '../api/recipesApi';
import type { Publication, PublicationChoices } from '../types/publicRecipe';
import type { Recipe } from '../types/recipe';
import { reportError } from '../utils/errors';
import { isOutdated, publicationProblem } from '../utils/publicationMessages';
import type { RecipeChanges } from '../utils/recipeChanges';
import { showLatest, type RecipeMutationContext } from './recipeMutationContext';
import type { ActionResult, Publications } from './usePublications';

interface UseMakePublicWindowOptions {
  canPublish: boolean;
  recipes: readonly Recipe[];
  recipeContext: RecipeMutationContext;
  /** What this tab is changing: useRecipeMutations' `changes`. Asked for only after a render. */
  changes: () => RecipeChanges;
  publications: Publications;
}

/**
 * The recipe in the window, read again so that its notes and photo are shown as they are stored now.
 * `readingAgain`: after the API refused what was shown. The choices made stay on screen meanwhile.
 */
export type LatestRecipe =
  | { status: 'loading' }
  | { status: 'ready'; readingAgain: boolean }
  | { status: 'failed'; problem: string };

/** The "Make recipe public" window: which recipe is in it, and what the actions pressed in it came to. */
export function useMakePublicWindow(options: UseMakePublicWindowOptions) {
  const { canPublish, recipes, recipeContext, publications } = options;
  const { storageMode, notify } = recipeContext;
  const { readAgain } = publications;
  const [openId, setOpenId] = useState<string | null>(null);
  const recipe = (canPublish && recipes.find(({ id }) => id === openId)) || null;
  // Gone with its recipe, as when that was deleted on another device. Closed for good: were the recipe to
  // come back with a later load, the window would open by itself.
  if (openId !== null && !recipe) setOpenId(null);
  const windowId = recipe?.id;

  const [latest, setLatest] = useState<LatestRecipe>({ status: 'loading' });
  const [reads, setReads] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  /** The recipe whose window an action was pressed in: its result must not end unseen. */
  const [busyId, setBusyId] = useState<string | null>(null);
  const current = useRef({ ...options, windowId });
  useEffect(() => {
    current.current = { ...options, windowId };
  });
  useEffect(() => {
    if (windowId === undefined) return;
    const isCurrent = captureApiSession();
    const controller = new AbortController();
    const { signal } = controller;
    const isWanted = () => !signal.aborted && isCurrent();
    setLatest((now) => (now.status === 'ready' ? { status: 'ready', readingAgain: true } : { status: 'loading' }));
    const { recipeContext: context, changes } = current.current;
    const version = context.versions.get(windowId);
    const changing = changes().watch();
    const read = async () => {
      try {
        const [stored, list] = await Promise.all([getRecipe(windowId, storageMode), readAgain(isCurrent, signal)]);
        if (!isWanted() || !list) return;
        if ('error' in list) throw list.error;
        // What this tab changed or is changing since is newer than the read, which must not undo it. Should
        // the notes or photo on screen then not be the stored ones, the API refuses them.
        const isChangedHere = changing.ids.has(windowId) || context.versions.get(windowId) !== version;
        if (!isChangedHere) showLatest(context, stored);
        setLatest({ status: 'ready', readingAgain: false });
      } catch (err) {
        // Nobody waits for it any more.
        if (!isWanted()) return;
        reportError('Read a recipe to make public', err);
        const why = publicationProblem(err);
        setLatest((now) =>
          now.status === 'ready' ? { status: 'ready', readingAgain: false } : { status: 'failed', problem: why }
        );
        setProblem((shown) => shown && `${shown} It could not be read again. ${why}`);
      } finally {
        changing.stop();
      }
    };
    void read();
    return () => controller.abort();
  }, [windowId, storageMode, reads, readAgain]);

  /** Only ever called by a press, so no answer can open a window over what the owner does by then. */
  const open = (recipeId: string) => {
    if (!recipes.some(({ id }) => id === recipeId)) {
      notify('That recipe is not in your list here. Refresh your recipes, then try again.');
      return;
    }
    // Not for one moment as the last recipe's window was.
    setLatest({ status: 'loading' });
    setProblem(null);
    setOpenId(recipeId);
  };

  /** Closes the window when its action worked; else the window stays, and says why it did not. */
  const runFor = async (recipeId: string, action: () => Promise<ActionResult>) => {
    if (publications.busy) return;
    setProblem(null);
    setBusyId(recipeId);
    const result = await action().finally(() => setBusyId((now) => (now === recipeId ? null : now)));
    if (result.outcome === 'dropped') return;
    // Its window can be gone with its recipe, and that of another one be open by now.
    const isShown = current.current.windowId === recipeId;
    if (result.outcome === 'done') {
      setOpenId((now) => (now === recipeId ? null : now));
      notify(result.text);
    } else if (!isShown) {
      notify(result.text);
    } else {
      setProblem(result.text);
      if (isOutdated(result.error)) {
        // Show what the notes and the photo are by now, before anything can be sent again.
        setLatest({ status: 'ready', readingAgain: true });
        setReads((n) => n + 1);
      }
    }
  };

  return {
    recipe,
    latest,
    problem,
    busy: busyId !== null && busyId === windowId && publications.busy,
    open,
    close: () => setOpenId(null),
    tryAgain: () => {
      setProblem(null);
      setReads((n) => n + 1);
    },
    publish: (toPublish: Recipe, choices: PublicationChoices, isPublic: boolean) =>
      runFor(toPublish.id, () => publications.publish(toPublish, choices, isPublic)),
    remove: (publication: Publication) => runFor(publication.recipeId, () => publications.remove(publication)),
    /** For the end of a session. */
    reset: () => {
      setOpenId(null);
      setProblem(null);
      setBusyId(null);
    },
  };
}
