import { useCallback, useState, type Dispatch, type SetStateAction } from 'react';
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

  const closeRestoreSamples = useCallback(() => {
    setShowRestoreSamples(false);
    setRestoreError(null);
  }, []);

  // Runs from a click, so like the recipe handlers it is the UI boundary: every error is logged
  // with reportError and shown in the dialog, which stays open so the user can retry.
  const handleRestoreSamples = async (mode: SampleRestoreMode) => {
    const isCurrent = captureSession();
    setRestoringSamples(true);
    setRestoreError(null);
    try {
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
      setRestoreError(errorMessage(err, 'Could not restore the sample recipes'));
    } finally {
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
