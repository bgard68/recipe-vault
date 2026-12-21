import { useRef, useState, type ChangeEvent, type Dispatch, type SetStateAction } from 'react';
import { newIdempotencyKey } from '../api/idempotencyKey';
import { importRecipes } from '../api/recipesApi';
import type { RecipeVersions } from '../api/recipeVersions';
import { errorMessage, isKeyedSaveStillRunning, reportError, STILL_SAVING_MESSAGE } from '../utils/errors';
import type { Recipe, RecipeInput, StorageMode } from '../types/recipe';

interface UseImportExportOptions {
  recipes: Recipe[];
  storageMode: StorageMode;
  captureSession: () => () => boolean;
  notify: (message: string) => void;
  setRecipes: Dispatch<SetStateAction<Recipe[]>>;
  /** Each recipe's version; imported recipes are recorded here. */
  versions: RecipeVersions;
}

/** Exporting the list as a JSON backup, and importing one through a hidden file input. */
export function useImportExport({
  recipes,
  storageMode,
  captureSession,
  notify,
  setRecipes,
  versions,
}: UseImportExportOptions) {
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const importInFlight = useRef(false);

  const handleExport = () => {
    const blob = new Blob([JSON.stringify(recipes, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `recipe-vault-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    notify(`Exported ${recipes.length} recipes`);
  };

  const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    // One import at a time: a second file picked while the first is saving would be imported
    // alongside it. The Import button is also disabled while this runs.
    if (!file || importInFlight.current) return;
    importInFlight.current = true;
    setImporting(true);
    const isCurrent = captureSession();

    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.recipes)
        ? parsed.recipes
        : null;
      if (!list) {
        notify('Invalid JSON backup format');
        return;
      }
      // One key per file picked, made only if the API is called: every retry of this import
      // carries it, a new pick does not.
      const { recipes: created, etags } = await importRecipes(
        list as RecipeInput[],
        storageMode,
        () => newIdempotencyKey()
      );
      if (!isCurrent()) return;
      versions.recordEach(created, etags);
      setRecipes((prev) => [...created, ...prev]);
      notify(`Imported ${created.length} recipe${created.length === 1 ? '' : 's'}`);
    } catch (err) {
      // JSON.parse's SyntaxError means the file itself is bad; a 409 means the import is still
      // running on the server, not that it failed; anything else (a failed save to the API or
      // to browser storage) keeps its own message instead of being blamed on the file.
      reportError('Import recipes', err);
      notify(
        err instanceof SyntaxError
          ? 'Could not read JSON file'
          : isKeyedSaveStillRunning(err)
          ? STILL_SAVING_MESSAGE
          : errorMessage(err, 'Import failed')
      );
    } finally {
      importInFlight.current = false;
      setImporting(false);
    }
  };

  return { importing, fileInputRef, handleExport, handleImportFile };
}
