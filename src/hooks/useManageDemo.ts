import { useEffect, useRef, useState } from 'react';
import type { Publication } from '../types/publicRecipe';
import type { AuthSessionState, Recipe, StorageMode } from '../types/recipe';
import { updatedText } from '../utils/demoPanelText';
import type { RecipeChanges } from '../utils/recipeChanges';
import type { RecipeMutationContext } from './recipeMutationContext';
import { useAddBuiltIns, type ReadForRefresh } from './useAddBuiltIns';
import type { AppView } from './useAppView';
import { useCanPublish } from './useCanPublish';
import { useMakePublicWindow } from './useMakePublicWindow';
import { usePublications, type DemoUpdateResult } from './usePublications';

interface UseManageDemoOptions {
  session: AuthSessionState | null;
  view: AppView;
  recipes: Recipe[];
  /** While the list loads or could not be loaded, what is missing from it is not known. */
  loading: boolean;
  loadError: string | null;
  fetchUserRecipes: (mode: StorageMode) => Promise<void>;
  recipeContext: RecipeMutationContext;
  /** See useMakePublicWindow. */
  changes: () => RecipeChanges;
  readForRefresh: ReadForRefresh;
}

/** The owner's own list, as the page needs to know it. */
export type OwnListState = { status: 'loading' | 'ready' } | { status: 'failed'; problem: string };

/**
 * Everything the site's owner has for the public recipes: the "Make recipe public" window and the page
 * "Manage demo". For anybody else `canPublish` is false, nothing of it is shown and no request is sent.
 */
export function useManageDemo(options: UseManageDemoOptions) {
  const { session, view, recipes, loading, loadError, recipeContext, changes, readForRefresh } = options;
  const { storageMode, notify, setRecipes, versions } = recipeContext;
  const canPublish = useCanPublish(session);
  const onPage = canPublish && view === 'manage-demo';
  const publications = usePublications(onPage, recipes);
  const window = useMakePublicWindow({ canPublish, recipes, recipeContext, changes, publications });

  /** What the last "Update the demo" came to, for as long as the page is open. */
  const [update, setUpdate] = useState<Exclude<DemoUpdateResult, { outcome: 'dropped' }> | null>(null);
  const [removeProblem, setRemoveProblem] = useState<string | null>(null);
  const [copyNote, setCopyNote] = useState('');
  const showsPage = useRef(onPage);
  useEffect(() => {
    showsPage.current = onPage;
    if (onPage) return;
    setUpdate(null);
    setRemoveProblem(null);
    setCopyNote('');
  }, [onPage]);

  /** On its line on the page; in passing when the owner has gone to another view. */
  const sayCopied = (text: string) => {
    if (showsPage.current) setCopyNote(text);
    else if (text) notify(text);
  };
  const adding = useAddBuiltIns({ recipes, storageMode, setRecipes, versions, say: sayCopied, readForRefresh });

  const forgetResults = () => {
    setUpdate(null);
    setRemoveProblem(null);
  };

  let ownList: OwnListState = { status: loading ? 'loading' : 'ready' };
  if (!loading && loadError !== null) ownList = { status: 'failed', problem: loadError };

  return {
    canPublish,
    publications,
    adding: { ...adding, note: copyNote },
    ownList,
    reloadOwnList: () => void options.fetchUserRecipes(storageMode),
    window,
    openWindow: (recipeId: string) => {
      forgetResults();
      window.open(recipeId);
    },
    page: {
      update,
      removeProblem,
      remove: async (publication: Publication) => {
        forgetResults();
        const result = await publications.remove(publication);
        if (result.outcome === 'dropped') return;
        // What went wrong stays on the page to be read.
        if (result.outcome === 'failed' && showsPage.current) setRemoveProblem(result.text);
        else notify(result.text);
      },
      updateDemo: async () => {
        forgetResults();
        const result = await publications.updateAll();
        if (result.outcome === 'dropped') return;
        if (showsPage.current) setUpdate(result);
        else if (result.outcome === 'notRead' || result.failures.size > 0 || result.outdated.size > 0) {
          notify('Not everything in the demo is updated. Open Manage demo to see why.');
        } else if (result.updated.length > 0) notify(`${updatedText(result.updated).heading}.`);
      },
    },
    /** For the end of a session: nothing of it may reach the next person. */
    reset: () => {
      window.reset();
      forgetResults();
      setCopyNote('');
      publications.forget();
      adding.forgetSubmissions();
    },
  };
}

export type ManageDemo = ReturnType<typeof useManageDemo>;
