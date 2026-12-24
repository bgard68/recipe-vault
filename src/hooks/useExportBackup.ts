import { useEffect, useRef, useState } from 'react';
import { getCurrentSession } from '../api/authSessionStore';
import { getPhoto } from '../api/photosApi';
import { keptPhoto, readLocalPhoto } from '../api/photoStore';
import type { Recipe, StorageMode } from '../types/recipe';
import { backupText, type PhotosByPlace } from '../utils/backupPhotos';
import { errorMessage, reportError } from '../utils/errors';
import { photosText } from '../utils/photoMessages';
import { collectPhotos, type PhotoSource } from '../utils/photoTransfers';

const exported = (count: number) => `Exported ${count} recipe${count === 1 ? '' : 's'}`;

interface UseExportBackupOptions {
  recipes: Recipe[];
  storageMode: StorageMode;
  captureSession: () => () => boolean;
  notify: (message: string) => void;
}

/** An export that waits for its pictures, or for "Save file". */
interface ExportRun {
  /** The list as it was when Export was pressed. */
  recipes: readonly Recipe[];
  /** How many of them have a picture. */
  total: number;
  isCurrent: () => boolean;
  controller: AbortController;
}

/** What the export dialog shows; ExportPhotosDialog renders it. */
export type ExportView =
  | { step: 'collecting'; done: number; total: number }
  | { step: 'ready'; photos: PhotosByPlace; total: number; stoppedBy: unknown };

export type ExportBackupState = ReturnType<typeof useExportBackup>;

function sourceOf(storageMode: StorageMode): PhotoSource {
  const userId = getCurrentSession()?.userId;
  return {
    onDevice: async ({ id, photo }) => {
      if (!photo || userId === undefined) return null;
      const which = { userId, recipeId: id, photo };
      return storageMode === 'browser-local' ? await readLocalPhoto(which) : await keptPhoto(which);
    },
    download: getPhoto,
  };
}

function saveToFile(recipes: readonly Recipe[], photos: PhotosByPlace): void {
  const url = URL.createObjectURL(new Blob([backupText(recipes, photos)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `recipe-vault-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Exports the list as a JSON backup, with the users' own pictures. Without pictures the file is saved
 * at once. Otherwise they are collected first, which can take minutes, and then the user presses "Save
 * file": a browser may block a download that starts long after the click.
 */
export function useExportBackup({ recipes, storageMode, captureSession, notify }: UseExportBackupOptions) {
  const [view, setView] = useState<ExportView | null>(null);
  const run = useRef<ExportRun | null>(null);

  const close = () => {
    run.current?.controller.abort();
    run.current = null;
    setView(null);
  };

  // As in useImportExport: when the session ends, its recipes must not stay on screen. A session change
  // always renders the app, and this effect runs after every render.
  useEffect(() => {
    if (run.current && !run.current.isCurrent()) close();
  });
  useEffect(() => () => run.current?.controller.abort(), []);

  const collect = async (mine: ExportRun, have: PhotosByPlace) => {
    const { recipes: listed, total, controller } = mine;
    /** False once the export was cancelled, or its session has ended. */
    const isWanted = () => run.current === mine && mine.isCurrent();
    setView({ step: 'collecting', done: have.size, total });
    try {
      const { photos, stoppedBy } = await collectPhotos(listed, have, sourceOf(storageMode), {
        signal: controller.signal,
        onProgress: (done) => {
          if (isWanted()) setView({ step: 'collecting', done, total });
        },
      });
      if (isWanted()) setView({ step: 'ready', photos, total, stoppedBy });
    } catch (err) {
      // Cancelled, or the session or the page is gone: collectPhotos rejects with the abort's reason,
      // and nobody waits for this export any more.
      if (controller.signal.aborted) return;
      reportError('Export recipes', err);
      if (!isWanted()) return;
      close();
      notify(errorMessage(err, 'Export failed'));
    }
  };

  const handleExport = () => {
    // One at a time: its dialog is open.
    if (run.current) return;
    const total = recipes.filter((recipe) => recipe.photo).length;
    if (total === 0) {
      saveToFile(recipes, new Map());
      notify(exported(recipes.length));
      return;
    }
    run.current = { recipes, total, isCurrent: captureSession(), controller: new AbortController() };
    void collect(run.current, new Map());
  };

  /** Tries the pictures that are missing again. */
  const retry = () => {
    if (run.current && view?.step === 'ready') void collect(run.current, view.photos);
  };

  const save = () => {
    if (!run.current || view?.step !== 'ready') return;
    const { recipes: listed } = run.current;
    saveToFile(listed, view.photos);
    close();
    const photos = view.photos.size > 0 ? ` and ${photosText(view.photos.size)}` : '';
    notify(`${exported(listed.length)}${photos}`);
  };

  return { view, handleExport, retry, save, close };
}
