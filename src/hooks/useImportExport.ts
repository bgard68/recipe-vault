import { useEffect, useRef, useState, type ChangeEvent, type Dispatch, type SetStateAction } from 'react';
import { getCurrentSession } from '../api/authSessionStore';
import { importRecipes } from '../api/recipesApi';
import type { RecipeVersions } from '../api/recipeVersions';
import { MAX_BACKUP_BYTES, readFilePhotos, type FilePhotos, type PhotosByPlace } from '../utils/backupPhotos';
import { ApiError, errorMessage, isDomException, reportError } from '../utils/errors';
import { FILE_UNREADABLE, importMessage, mayHaveBeenSaved, NOT_A_BACKUP, type ImportOutcome } from '../utils/importMessage';
import { photosForListed, photosForSaved, type SavedChunk } from '../utils/importPhotos';
import {
  halve,
  importEntries,
  planImport,
  readBackupFile,
  type ImportChunk,
  type ImportEntry,
  type ImportPlan,
} from '../utils/importPlan';
import { splitRepeats, type AskAboutRepeats } from '../utils/importRepeats';
import { BACKUP_TOO_BIG } from '../utils/photoMessages';
import { stopsPhotosToo } from '../utils/photoTransfers';
import { withSavedFirst } from '../utils/recipeList';
import { createUnfinishedImports, type ImportJob } from '../utils/unfinishedImports';
import { trackAbortableWrite } from '../utils/writesInFlight';
import type { Recipe, StorageMode } from '../types/recipe';
import { useExportBackup } from './useExportBackup';
import { useImportPhotos, type ImportRun } from './useImportPhotos';
import { useReturnFocus } from './useReturnFocus';
import { useSubmissionKeys } from './useSubmissionKeys';

interface UseImportExportOptions {
  recipes: Recipe[];
  /**
   * Asked before anything is saved when the list already has some of the file's recipes (see
   * useImportRepeats). Without it every recipe is imported.
   */
  askAboutRepeats?: AskAboutRepeats;
  storageMode: StorageMode;
  captureSession: () => () => boolean;
  notify: (message: string) => void;
  setRecipes: Dispatch<SetStateAction<Recipe[]>>;
  /** Each recipe's version; imported recipes are recorded here. */
  versions: RecipeVersions;
}

const recipesOf = (chunk: ImportChunk) => chunk.map((entry) => entry.recipe);
const slotOf = (chunk: ImportChunk) => `import:${chunk[0].position}`;

/**
 * Exporting the list as a JSON backup, and importing one through a hidden file input: the recipes here,
 * the user's own pictures of them in useExportBackup and useImportPhotos.
 */
export function useImportExport({
  recipes,
  askAboutRepeats,
  storageMode,
  captureSession,
  notify,
  setRecipes,
  versions,
}: UseImportExportOptions) {
  const [importing, setImporting] = useState(false);
  const exporting = useExportBackup({ recipes, storageMode, captureSession, notify });
  const photos = useImportPhotos({ storageMode, notify, setRecipes, versions });
  // Also once the dialog about pictures that are missing is closed, after the import has ended.
  const rememberFocus = useReturnFocus(importing || photos.view !== null);
  const [unfinished] = useState(createUnfinishedImports);
  // The list as it is once the file has been read, not as it was when the file was picked.
  const listed = useRef(recipes);
  useEffect(() => {
    listed.current = recipes;
  }, [recipes]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  /** The import that `importing` stands for; null when none runs for this session. */
  const run = useRef<ImportRun | null>(null);
  // One key per chunk, kept until the whole file is in: importing the file again after a failure
  // repeats the chunks already saved, and the server answers with those recipes, not new ones.
  const keys = useSubmissionKeys();

  // A big import can wait up to a minute for the rate limit. If the session ends meanwhile, stop
  // it there. The resend would be refused anyway (authenticatedFetch.ts sends nothing for a
  // session that has ended), but only once the wait is over, and then as an error in the log. A
  // session change is React state in useSession, so it always renders the app, and this effect
  // runs after every render.
  //
  // The run is let go at once, not when it ends: it may be waiting for a sign-in pop-up, which no
  // abort reaches, and that must not hold back the next session's import. Only the same user's
  // delete-all still waits for it, as it does for a save (see trackAbortableWrite).
  useEffect(() => {
    if (!run.current || run.current.isCurrent()) return;
    run.current.controller.abort();
    run.current = null;
    setImporting(false);
  });
  useEffect(() => () => run.current?.controller.abort(), []);

  /**
   * Sends the plan's chunks one after another, adding each to the list and to `savedChunks` as it is
   * saved, and stops at the first failure. Null when the session changed: the result is then nobody's
   * to see.
   */
  const sendChunks = async (
    plan: ImportPlan,
    { isCurrent, controller }: ImportRun,
    savedChunks: SavedChunk[]
  ): Promise<ImportOutcome | null> => {
    const outcome: ImportOutcome = {
      total: plan.total,
      imported: 0,
      droppedLinks: 0,
      tooLarge: [...plan.tooLarge],
      failure: null,
    };
    const queue = [...plan.chunks];
    for (let chunk = queue.shift(); chunk; chunk = queue.shift()) {
      const inputs = recipesOf(chunk);
      const slot = slotOf(chunk);
      try {
        // Counted as this user's, also if the session ends meanwhile, so that a delete-all after
        // signing in again waits for a chunk that may still be saved.
        const saved = await trackAbortableWrite(getCurrentSession()?.userId, isCurrent, () =>
          importRecipes(inputs, storageMode, () => keys.keyFor(slot, inputs), controller.signal)
        );
        if (!isCurrent()) return null;
        versions.recordEach(saved.recipes, saved.etags);
        setRecipes((prev) => withSavedFirst(prev, saved.recipes));
        outcome.imported += saved.recipes.length;
        outcome.droppedLinks += chunk.reduce((sum, entry) => sum + entry.droppedLinks, 0);
        savedChunks.push({ chunk, recipes: saved.recipes });
      } catch (error) {
        // The run was stopped above (sign-out, another sign-in, unmount): fetchWithRetry rethrows
        // the abort reason. Nobody wants this import any more, so it is not an error to report.
        if (controller.signal.aborted && isDomException(error, 'AbortError')) return null;
        // 413: a chunk within the request limit can still be too large for the server to store in
        // one step, because stored text takes more room (RecipeBatchLimit). Nothing was saved, so
        // send it as two halves; a recipe refused alone is reported by the final message.
        // Not after a session change: the halves would be sent as the next person's.
        if (error instanceof ApiError && error.status === 413 && isCurrent()) {
          if (chunk.length > 1) queue.unshift(...halve(chunk));
          else outcome.tooLarge.push(...chunk);
          continue;
        }
        // Later chunks are not tried: most failures (the service down, the recipe limit reached)
        // would only repeat, and the user is told what is left.
        reportError('Import recipes', error);
        outcome.failure = { error, chunk };
        return isCurrent() ? outcome : null;
      }
    }
    // All in: importing the same file again is a new action.
    for (const { chunk } of savedChunks) keys.forget(slotOf(chunk), recipesOf(chunk));
    return outcome;
  };

  // Browser-preview mode sends no request, so no request limit applies: one step, all or nothing.
  const planFor = (entries: ImportEntry[]): ImportPlan =>
    storageMode === 'browser-local'
      ? { chunks: entries.length > 0 ? [entries] : [], tooLarge: [], total: entries.length }
      : planImport(entries);

  /** What to import from a file, once the user has said what to do with recipes already listed. Null: nothing. */
  const chooseJob = async (
    entries: ImportEntry[],
    filePhotos: PhotosByPlace,
    { isCurrent, controller }: ImportRun
  ): Promise<ImportJob | null> => {
    const everything = { plan: planFor(entries), skipped: 0, forListed: [] };
    if (!askAboutRepeats) return everything;
    const { repeated, fresh, listedAs } = splitRepeats(entries, listed.current);
    if (repeated.length === 0) return everything;
    const forListed = photosForListed(repeated, listedAs, filePhotos);
    const found = { total: entries.length, repeated, photosToAdd: forListed.length };
    const choice = await askAboutRepeats(found, controller.signal);
    if (choice === 'cancel' || !isCurrent()) return null;
    if (choice === 'copies') return everything;
    if (fresh.length === 0 && forListed.length === 0) return null;
    return { plan: planFor(fresh), skipped: repeated.length, forListed };
  };

  /** Adds the file's pictures to the recipes that are in now, and tells the user how the import ended. */
  const importPhotos = async (
    { byPlace, unusable }: FilePhotos,
    job: ImportJob,
    savedChunks: readonly SavedChunk[],
    outcome: ImportOutcome,
    current: ImportRun
  ) => {
    const { toAdd, unmatched } = photosForSaved(savedChunks, byPlace);
    // An earlier try of this import may have added some of these already.
    const withPhoto = new Set(listed.current.flatMap((recipe) => (recipe.photo ? [recipe.id] : [])));
    const all = [...toAdd, ...job.forListed.filter(({ recipeId }) => !withPhoto.has(recipeId))];
    const onlyPhotos = outcome.total === 0 && job.forListed.length > 0;
    const recipesText = onlyPhotos ? null : importMessage(outcome);
    // With the service out of reach, each picture would only fail as slowly as the recipes did.
    const hopeless = outcome.failure !== null && stopsPhotosToo(outcome.failure.error);
    const failed = hopeless ? all.map((photo) => ({ photo, mayWorkLater: true })) : [];
    await photos.add(hopeless ? [] : all, { recipesText, added: 0, failed, unmatched, unusable }, current);
  };

  const importFile = async (file: File, current: ImportRun) => {
    if (file.size > MAX_BACKUP_BYTES) {
      notify(BACKUP_TOO_BIG);
      return;
    }
    const text = await file.text();
    const backup = readBackupFile(text);
    if (!current.isCurrent()) return;
    if (!backup) {
      notify(NOT_A_BACKUP);
      return;
    }
    const entries = importEntries(backup.recipes);
    const places = new Set(entries.map((entry) => entry.position));
    const filePhotos = readFilePhotos(backup.photos, (place) => places.has(place));
    const userId = getCurrentSession()?.userId;
    // An import that stopped half-way goes on as it began, without asking again.
    const begun = unfinished.find(text, userId);
    const job = begun ?? (await chooseJob(entries, filePhotos.byPlace, current));
    if (!job) return;
    if (!begun) unfinished.begin(text, userId, job);
    const savedChunks: SavedChunk[] = [];
    const outcome = await sendChunks(job.plan, current, savedChunks);
    if (!outcome) return;
    // A first try that certainly saved nothing leaves nothing to go on with. The next one compares
    // the file with the list as it is then, and asks again.
    const nothingSaved = !begun && outcome.imported === 0 && !mayHaveBeenSaved(outcome.failure?.error);
    if (!outcome.failure || nothingSaved) unfinished.finish(text, userId);
    const ended = { ...outcome, skipped: job.skipped, repeated: begun !== null };
    await importPhotos(filePhotos, job, savedChunks, ended, current);
  };

  /** Runs one import, or one more try of its pictures, unless one is running. */
  const startRun = async (work: (mine: ImportRun) => Promise<void>) => {
    // One import at a time: a second file picked while the first is saving would be imported
    // alongside it. The Import button is also disabled while this runs.
    if (run.current) return;
    const mine: ImportRun = { isCurrent: captureSession(), controller: new AbortController() };
    run.current = mine;
    // Set inside the try, so its finally always clears it: `importing` also holds back "delete
    // all my data", and a flag left set would block that for the rest of the session.
    try {
      setImporting(true);
      await work(mine);
    } catch (err) {
      // JSON.parse's SyntaxError means the file itself is bad; anything else here is the file not
      // being readable. A chunk that fails to save does not get here (see sendChunks). After a
      // session change the message is nobody's to see, so it is only logged.
      reportError('Import recipes', err);
      if (mine.isCurrent()) {
        // The names file.text() rejects with; the browser's own words for them say little.
        const unreadable = isDomException(err, 'NotReadableError', 'NotFoundError', 'SecurityError');
        const other = unreadable ? FILE_UNREADABLE : errorMessage(err, 'Import failed');
        notify(err instanceof SyntaxError ? NOT_A_BACKUP : other);
      }
    } finally {
      // Let go already when the session changed (above); `run` may then be the next session's.
      if (run.current === mine) {
        run.current = null;
        setImporting(false);
      }
    }
  };

  const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || run.current) return;
    rememberFocus();
    await startRun((mine) => importFile(file, mine));
  };

  const forgetSubmissions = () => {
    keys.reset();
    unfinished.reset();
  };

  return {
    importing,
    fileInputRef,
    handleExport: exporting.handleExport,
    handleImportFile,
    forgetSubmissions,
    /** For BackupPhotosDialog. */
    photoBackup: { exporting, adding: { ...photos, retry: () => startRun(photos.retry) } },
  };
}
