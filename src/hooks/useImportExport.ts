import { useEffect, useRef, useState, type ChangeEvent, type Dispatch, type SetStateAction } from 'react';
import { getCurrentSession } from '../api/authSessionStore';
import { importRecipes } from '../api/recipesApi';
import type { RecipeVersions } from '../api/recipeVersions';
import { ApiError, errorMessage, isDomException, reportError } from '../utils/errors';
import { importMessage, mayHaveBeenSaved, NOT_A_BACKUP, type ImportOutcome } from '../utils/importMessage';
import {
  halve,
  importEntries,
  planImport,
  readBackup,
  type ImportChunk,
  type ImportEntry,
  type ImportPlan,
} from '../utils/importPlan';
import { splitRepeats, type AskAboutRepeats } from '../utils/importRepeats';
import { withSavedFirst } from '../utils/recipeList';
import { createUnfinishedImports, type ImportJob } from '../utils/unfinishedImports';
import { trackAbortableWrite } from '../utils/writesInFlight';
import type { Recipe, StorageMode } from '../types/recipe';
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

/** The import in progress: the session it belongs to, and how to stop it. */
interface ImportRun {
  isCurrent: () => boolean;
  controller: AbortController;
}

const recipesOf = (chunk: ImportChunk) => chunk.map((entry) => entry.recipe);
const slotOf = (chunk: ImportChunk) => `import:${chunk[0].position}`;

/** Exporting the list as a JSON backup, and importing one through a hidden file input. */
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
  const rememberFocus = useReturnFocus(importing);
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

  /**
   * Sends the plan's chunks one after another, adding each to the list as it is saved, and stops
   * at the first failure. Null when the session changed: the result is then nobody's to see.
   */
  const sendChunks = async (plan: ImportPlan, { isCurrent, controller }: ImportRun): Promise<ImportOutcome | null> => {
    const outcome: ImportOutcome = {
      total: plan.total,
      imported: 0,
      droppedLinks: 0,
      tooLarge: [...plan.tooLarge],
      failure: null,
    };
    const queue = [...plan.chunks];
    const sent: ImportChunk[] = [];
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
        sent.push(chunk);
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
    for (const chunk of sent) keys.forget(slotOf(chunk), recipesOf(chunk));
    return outcome;
  };

  // Browser-preview mode sends no request, so no request limit applies: one step, all or nothing.
  const planFor = (entries: ImportEntry[]): ImportPlan =>
    storageMode === 'browser-local'
      ? { chunks: entries.length > 0 ? [entries] : [], tooLarge: [], total: entries.length }
      : planImport(entries);

  /** What to import from a file, once the user has said what to do with recipes already listed. Null: nothing. */
  const chooseJob = async (entries: ImportEntry[], { isCurrent, controller }: ImportRun): Promise<ImportJob | null> => {
    const everything = { plan: planFor(entries), skipped: 0 };
    if (!askAboutRepeats) return everything;
    const { repeated, fresh } = splitRepeats(entries, listed.current);
    if (repeated.length === 0) return everything;
    const choice = await askAboutRepeats({ total: entries.length, repeated }, controller.signal);
    if (choice === 'cancel' || !isCurrent()) return null;
    if (choice === 'copies') return everything;
    return fresh.length > 0 ? { plan: planFor(fresh), skipped: repeated.length } : null;
  };

  const importFile = async (file: File, current: ImportRun) => {
    const text = await file.text();
    const backup = readBackup(text);
    if (!current.isCurrent()) return;
    if (!backup) {
      notify(NOT_A_BACKUP);
      return;
    }
    const userId = getCurrentSession()?.userId;
    // An import that stopped half-way goes on as it began, without asking again.
    const begun = unfinished.find(text, userId);
    const job = begun ?? (await chooseJob(importEntries(backup), current));
    if (!job) return;
    if (!begun) unfinished.begin(text, userId, job);
    const outcome = await sendChunks(job.plan, current);
    if (!outcome) return;
    // A first try that certainly saved nothing leaves nothing to go on with. The next one compares
    // the file with the list as it is then, and asks again.
    const nothingSaved = !begun && outcome.imported === 0 && !mayHaveBeenSaved(outcome.failure?.error);
    if (!outcome.failure || nothingSaved) unfinished.finish(text, userId);
    notify(importMessage({ ...outcome, skipped: job.skipped, repeated: begun !== null }));
  };

  const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    // One import at a time: a second file picked while the first is saving would be imported
    // alongside it. The Import button is also disabled while this runs.
    if (!file || run.current) return;
    const mine: ImportRun = { isCurrent: captureSession(), controller: new AbortController() };
    run.current = mine;
    // Set inside the try, so its finally always clears it: `importing` also holds back "delete
    // all my data", and a flag left set would block that for the rest of the session.
    try {
      rememberFocus();
      setImporting(true);
      await importFile(file, mine);
    } catch (err) {
      // JSON.parse's SyntaxError means the file itself is bad; anything else here is the file not
      // being readable. A chunk that fails to save does not get here (see sendChunks). After a
      // session change the message is nobody's to see, so it is only logged.
      reportError('Import recipes', err);
      if (mine.isCurrent()) {
        notify(err instanceof SyntaxError ? NOT_A_BACKUP : errorMessage(err, 'Import failed'));
      }
    } finally {
      // Let go already when the session changed (above); `run` may then be the next session's.
      if (run.current === mine) {
        run.current = null;
        setImporting(false);
      }
    }
  };

  const forgetSubmissions = () => {
    keys.reset();
    unfinished.reset();
  };

  return { importing, fileInputRef, handleExport, handleImportFile, forgetSubmissions };
}
