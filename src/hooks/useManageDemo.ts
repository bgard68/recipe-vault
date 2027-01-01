import { useEffect, useRef, useState } from 'react';
import type { AuthSessionState, Recipe, StorageMode } from '../types/recipe';
import type { RecipeChanges } from '../utils/recipeChanges';
import type { RecipeMutationContext } from './recipeMutationContext';
import { useAddBuiltIns, type ReadForRefresh } from './useAddBuiltIns';
import type { AppView } from './useAppView';
import { useCanPublish } from './useCanPublish';
import { useCopyLinks } from './useCopyLinks';
import { useDemoActions } from './useDemoActions';
import { usePublications } from './usePublications';

interface UseManageDemoOptions {
  session: AuthSessionState | null;
  view: AppView;
  recipes: Recipe[];
  /** While the list loads or could not be loaded, what is missing from it is not known. */
  loading: boolean;
  loadError: string | null;
  fetchUserRecipes: (mode: StorageMode) => Promise<void>;
  recipeContext: RecipeMutationContext;
  /** What this tab is changing: useRecipeMutations' `changes`. Asked for only after a render. */
  changes: () => RecipeChanges;
  readForRefresh: ReadForRefresh;
  /** A recipe's window or form is open, which says whether the recipe is in the demo: that is read then too. */
  recipeOpen?: boolean;
}

/** The owner's own list, as the page needs to know it. */
export type OwnListState = { status: 'loading' | 'ready' } | { status: 'failed'; problem: string };

/**
 * Everything the site's owner has for the public recipes: the page "Manage demo", and what a recipe's window
 * and form do with the demo. For anybody else `canPublish` is false, nothing of it is shown and no request is sent.
 */
export function useManageDemo(options: UseManageDemoOptions) {
  const { session, view, recipes, loading, loadError, recipeContext, changes, readForRefresh, recipeOpen = false } = options;
  const { storageMode, notify, setRecipes, versions } = recipeContext;
  const canPublish = useCanPublish(session);
  const onPage = canPublish && view === 'manage-demo';
  const publications = usePublications(onPage || (canPublish && recipeOpen));
  const [copyNote, setCopyNote] = useState('');
  const showsPage = useRef(onPage);
  useEffect(() => {
    showsPage.current = onPage;
    if (!onPage) setCopyNote('');
  }, [onPage]);

  /** On its line on the page; in passing when the owner has gone to another view. */
  const sayCopied = (text: string) => {
    if (showsPage.current) setCopyNote(text);
    else if (text) notify(text);
  };
  const ownListReady = !loading && loadError === null;
  const copyLinks = useCopyLinks({ recipes, ownListReady, publications, notify });
  const adding = useAddBuiltIns({
    recipes,
    storageMode,
    setRecipes,
    versions,
    changes,
    say: sayCopied,
    readForRefresh,
    links: publications.builtIns ?? [],
    onCopies: copyLinks.add,
  });
  const demo = useDemoActions({
    canPublish,
    onPage,
    recipes,
    ownListReady,
    recipeContext,
    changes,
    publications,
    addCopies: adding.add,
  });

  let ownList: OwnListState = { status: loading ? 'loading' : 'ready' };
  if (!loading && loadError !== null) ownList = { status: 'failed', problem: loadError };

  return {
    canPublish,
    publications,
    /** The switches, questions and buttons, on the page and in a recipe's window. */
    demo,
    adding: { ...adding, note: copyNote },
    ownList,
    reloadOwnList: () => void options.fetchUserRecipes(storageMode),
    /** For the end of a session: nothing of it may reach the next person. */
    reset: () => {
      setCopyNote('');
      publications.forget();
      demo.reset();
      copyLinks.reset();
      adding.forgetSubmissions();
    },
  };
}

export type ManageDemo = ReturnType<typeof useManageDemo>;
