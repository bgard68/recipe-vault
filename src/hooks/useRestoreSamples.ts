import { useCallback, useState, type Dispatch, type SetStateAction } from 'react';
import { getCurrentSession } from '../api/authSessionStore';
import { restoreSampleRecipes } from '../api/recipesApi';
import type { RecipeVersions } from '../api/recipeVersions';
import { canonicalSampleId, type SampleRestoreMode } from '../api/sampleRestore';
import { reportError, requestErrorMessage } from '../utils/errors';
import { trackWrite } from '../utils/writesInFlight';
import type { Recipe, StorageMode } from '../types/recipe';
import { useSessionRuns, type SessionRun } from './useSessionRuns';

interface UseRestoreSamplesOptions {
  storageMode: StorageMode;
  captureSession: () => () => boolean;
  notify: (message: string) => void;
  setRecipes: Dispatch<SetStateAction<Recipe[]>>;
  setSelectedRecipe: Dispatch<SetStateAction<Recipe | null>>;
  /** Each recipe's version; restored samples are recorded here. */
  versions: RecipeVersions;
}

/** What useRestoreSamples returns; RestoreSamplesDialog renders the dialog from it. */
export type RestoreSamplesState = ReturnType<typeof useRestoreSamples>;

/** The restore-sample-recipes dialog: whether it is open, the request, and its error. */
export function useRestoreSamples({
  storageMode,
  captureSession,
  notify,
  setRecipes,
  setSelectedRecipe,
  versions,
}: UseRestoreSamplesOptions) {
  const [showRestoreSamples, setShowRestoreSamples] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  // One restore at a time. The dialog's buttons are disabled while busy, but that state reaches
  // the DOM only after a render; `begin` refuses at once, so a second call in the same tick (a
  // double click, or any caller that is not the dialog) sends nothing, as useRecipeMutations does.
  const runs = useSessionRuns(captureSession);

  const closeRestoreSamples = useCallback(() => {
    setShowRestoreSamples(false);
    setRestoreError(null);
  }, []);

  // Runs from a click, so like the recipe handlers it is the UI boundary: every error is logged
  // with reportError and shown in the dialog, which stays open so the user can retry.
  const handleRestoreSamples = async (mode: SampleRestoreMode) => {
    // Begun inside the try, so a failure to capture the session is shown like any other. Nothing
    // is marked as running then, and nothing is left to end.
    let run: SessionRun | null = null;
    try {
      run = runs.begin('restore');
      if (!run) return;
      setRestoreError(null);
      // Counted as this user's until it is answered, also if the session ends meanwhile, so that a
      // delete-all after signing in again waits for it.
      const result = await trackWrite(getCurrentSession()?.userId, () => restoreSampleRecipes(mode, storageMode));
      if (!run.isCurrent()) return;
      versions.recordEach(result.recipes, result.etags);
      // Restored samples replace the ones in the list (matched by sample id, so an old
      // browser-preview "demo-" copy is replaced too) and the rest are added at the top.
      const byId = new Map(result.recipes.map((r) => [r.id, r]));
      setRecipes((prev) => [
        ...result.recipes,
        ...prev.filter((r) => !byId.has(canonicalSampleId(r.id))),
      ]);
      // A reset sample may be open in the detail dialog; show the restored version.
      setSelectedRecipe((cur) => (cur ? byId.get(canonicalSampleId(cur.id)) ?? cur : cur));
      setShowRestoreSamples(false);
      const n = result.restoredCount;
      notify(
        n === 0
          ? 'All sample recipes are already there'
          : `Restored ${n} sample recipe${n === 1 ? '' : 's'}`
      );
    } catch (err) {
      reportError('Restore sample recipes', err);
      // After a session change the dialog is the next person's: the failure is only logged.
      if (!run || run.isCurrent()) setRestoreError(requestErrorMessage(err, 'Could not restore the sample recipes'));
    } finally {
      if (run) runs.end(run);
    }
  };

  return {
    showRestoreSamples,
    setShowRestoreSamples,
    restoringSamples: runs.active.has('restore'),
    restoreError,
    closeRestoreSamples,
    handleRestoreSamples,
  };
}
