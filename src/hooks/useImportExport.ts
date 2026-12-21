import { useRef, useState, type ChangeEvent, type Dispatch, type SetStateAction } from 'react';
import { newIdempotencyKey } from '../api/idempotencyKey';
import { importRecipes } from '../api/recipesApi';
import type { RecipeVersions } from '../api/recipeVersions';
import { errorMessage, isKeyedSaveStillRunning, reportError, STILL_SAVING_MESSAGE } from '../utils/errors';
import { droppedLinksNote, withoutHttpLinks } from '../utils/format';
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

/** True for a backup entry with a non-blank title; the import skips any other. */
function hasTitle(entry: unknown): boolean {
  if (typeof entry !== 'object' || entry === null) return false;
  const title = (entry as { title?: unknown }).title;
  return typeof title === 'string' && title.trim() !== '';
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
    // Set inside the try, so its finally always clears it: `importing` also holds back "delete
    // all my data", and a flag left set would block that for the rest of the session.
    try {
      setImporting(true);
      const isCurrent = captureSession();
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
      // Imported recipes are new, and the API refuses an http link on a new recipe: a backup
      // exported before the https-only rule may hold some. Each is left out, instead of the
      // whole import failing, and the user is told how many.
      let dropped = 0;
      const inputs = (list as unknown[]).map((entry) => {
        const cleaned = withoutHttpLinks(entry);
        // Counted only for entries that will be imported: an untitled one is skipped.
        if (hasTitle(entry)) dropped += cleaned.dropped;
        return cleaned.recipe;
      });
      // One key per file picked, made only if the API is called: every retry of this import
      // carries it, a new pick does not.
      const { recipes: created, etags } = await importRecipes(
        inputs as RecipeInput[],
        storageMode,
        () => newIdempotencyKey()
      );
      if (!isCurrent()) return;
      versions.recordEach(created, etags);
      setRecipes((prev) => [...created, ...prev]);
      notify(`Imported ${created.length} recipe${created.length === 1 ? '' : 's'}${droppedLinksNote(dropped)}`);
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
