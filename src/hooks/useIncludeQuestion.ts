import { useEffect, useRef, useState } from 'react';
import { captureApiSession } from '../api/authSessionStore';
import { getRecipe } from '../api/recipesApi';
import type { Recipe } from '../types/recipe';
import type { IncludePurpose } from '../utils/demoRowText';
import type { Ticked } from '../utils/demoRows';
import { reportError } from '../utils/errors';
import { isOutdated, publicationProblem } from '../utils/publicationMessages';
import type { RecipeChanges } from '../utils/recipeChanges';
import { showLatest, type RecipeMutationContext } from './recipeMutationContext';
import type { ActionResult, Publications } from './usePublications';

/**
 * The recipe in the question, read again. `readingAgain`: after the API refused what was shown. The choices
 * made stay on screen meanwhile.
 */
export type LatestRecipe =
  | { status: 'loading' }
  | { status: 'ready'; readingAgain: boolean }
  | { status: 'failed'; problem: string };

interface UseIncludeQuestionOptions {
  canPublish: boolean;
  recipes: readonly Recipe[];
  recipeContext: RecipeMutationContext;
  /** What this tab is changing: useRecipeMutations' `changes`. Asked for only after a render. */
  changes: () => RecipeChanges;
  publications: Publications;
  /** Sends the recipe with what the owner ticked. */
  publish: (recipe: Recipe, purpose: IncludePurpose, ticked: Ticked) => Promise<ActionResult>;
}

/**
 * The question which of a recipe's notes and photo may go out. The recipe is read again first, so that they
 * are shown as they are stored now, and again when the API says that they have changed since.
 */
export function useIncludeQuestion(options: UseIncludeQuestionOptions) {
  const { canPublish, recipes, recipeContext, publications, publish } = options;
  const { storageMode, notify } = recipeContext;
  const { readAgain } = publications;
  const [asked, setAsked] = useState<{ recipeId: string; purpose: IncludePurpose } | null>(null);
  const recipe = (canPublish && recipes.find(({ id }) => id === asked?.recipeId)) || null;
  // Gone with its recipe. Closed for good, or it would open by itself were the recipe to come back.
  if (asked !== null && !recipe) setAsked(null);
  const askedId = recipe?.id;

  const [latest, setLatest] = useState<LatestRecipe>({ status: 'loading' });
  const [reads, setReads] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const current = useRef({ ...options, askedId });
  useEffect(() => {
    current.current = { ...options, askedId };
  });

  useEffect(() => {
    if (askedId === undefined) return;
    const isCurrent = captureApiSession();
    const controller = new AbortController();
    const { signal } = controller;
    const isWanted = () => !signal.aborted && isCurrent();
    const { recipeContext: context, changes } = current.current;
    const version = context.versions.get(askedId);
    const changing = changes().watch();
    const read = async () => {
      try {
        const [stored, list] = await Promise.all([getRecipe(askedId, storageMode), readAgain(isCurrent, signal)]);
        if (!isWanted() || !list) return;
        if ('error' in list) throw list.error;
        // What this tab changed or is changing since is newer than the read, which must not undo it. Should
        // the notes or photo on screen then not be the stored ones, the API refuses them.
        const isChangedHere = changing.ids.has(askedId) || context.versions.get(askedId) !== version;
        if (!isChangedHere) showLatest(context, stored);
        setLatest({ status: 'ready', readingAgain: false });
      } catch (err) {
        // Nobody waits for it any more.
        if (!isWanted()) return;
        reportError('Read a recipe for the demo', err);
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
  }, [askedId, storageMode, reads, readAgain]);

  const answer = async (ticked: Ticked) => {
    if (!recipe || !asked || publications.busy || latest.status !== 'ready' || latest.readingAgain) return;
    const { id } = recipe;
    setProblem(null);
    setBusyId(id);
    const result = await publish(recipe, asked.purpose, ticked).finally(() =>
      setBusyId((now) => (now === id ? null : now))
    );
    if (result.outcome === 'dropped') return;
    if (result.outcome === 'done') {
      setAsked((now) => (now?.recipeId === id ? null : now));
      notify(result.text);
    } else if (current.current.askedId !== id) {
      // Closed meanwhile, or gone with its recipe: the result must not end unseen.
      notify(result.text);
    } else {
      setProblem(result.text);
      if (isOutdated(result.error)) {
        setLatest({ status: 'ready', readingAgain: true });
        setReads((n) => n + 1);
      }
    }
  };

  return {
    /** Null while nothing is asked. */
    recipe,
    purpose: asked?.purpose ?? 'put',
    latest,
    problem,
    busy: busyId !== null && busyId === askedId && publications.busy,
    /** Called by a press, or for Update once the list was read for it. */
    ask: (recipeId: string, purpose: IncludePurpose) => {
      setLatest({ status: 'loading' });
      setProblem(null);
      setReads((n) => n + 1);
      setAsked({ recipeId, purpose });
    },
    answer,
    close: () => setAsked(null),
    tryAgain: () => {
      setProblem(null);
      setLatest((now) => (now.status === 'ready' ? { status: 'ready', readingAgain: true } : { status: 'loading' }));
      setReads((n) => n + 1);
    },
    /** For the end of a session. */
    reset: () => {
      setAsked(null);
      setProblem(null);
      setBusyId(null);
    },
  };
}
