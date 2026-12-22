import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { restoreSampleRecipes } from '../api/recipesApi';
import type { RecipeVersions } from '../api/recipeVersions';
import { canonicalSampleId, type SampleRestoreMode } from '../api/sampleRestore';
import { errorMessage, reportError } from '../utils/errors';
import type { Recipe, StorageMode } from '../types/recipe';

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
  const [restoringSamples, setRestoringSamples] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  // One restore at a time. The dialog's buttons are disabled while busy, but that state reaches
  // the DOM only after a render; a ref is set at once, so a second call in the same tick (a
  // double click, or any caller that is not the dialog) sends nothing, as useRecipeMutations does.
  const restoreInFlight = useRef(false);

  const closeRestoreSamples = useCallback(() => {
    setShowRestoreSamples(false);
    setRestoreError(null);
  }, []);

  // Runs from a click, so like the recipe handlers it is the UI boundary: every error is logged
  // with reportError and shown in the dialog, which stays open so the user can retry.
  const handleRestoreSamples = async (mode: SampleRestoreMode) => {
    if (restoreInFlight.current) return;
    restoreInFlight.current = true;
    // Everything after the guard is set runs inside the try, so the finally always clears it:
    // if captureSession threw before the try, the guard would stay set and no restore could
    // ever run again.
    let isCurrent = () => true;
    try {
      isCurrent = captureSession();
      setRestoringSamples(true);
      setRestoreError(null);
      const result = await restoreSampleRecipes(mode, storageMode);
      if (!isCurrent()) return;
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
      if (isCurrent()) setRestoreError(errorMessage(err, 'Could not restore the sample recipes'));
    } finally {
      restoreInFlight.current = false;
      setRestoringSamples(false);
    }
  };

  return {
    showRestoreSamples,
    setShowRestoreSamples,
    restoringSamples,
    restoreError,
    closeRestoreSamples,
    handleRestoreSamples,
  };
}
