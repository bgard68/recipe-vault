import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { captureApiSession } from '../api/authSessionStore';
import type { OpenDocument } from '../api/kitchenApi';
import { UserDocumentStore, type DocumentSnapshot } from '../api/userDocumentStore';
import type { UserDocument } from '../types/kitchen';
import type { AuthSessionState } from '../types/recipe';
import { SessionChangedError } from '../utils/errors';

/** What useSession returns has all of these. */
export interface DocumentSession {
  session: AuthSessionState | null;
  captureSession: () => () => boolean;
  /** Ends the session and says why on the sign-in screen. */
  expireSession: () => void;
}

/** A UserDocument, and what the app needs around it: signing out and deleting data. */
export interface OwnedDocument<T> extends UserDocument<T> {
  /** See DocumentSnapshot. */
  incomplete: boolean;
  /**
   * Saves what is not saved yet and waits for it, but no longer than `limitMs`. Resolves to true
   * when everything is stored; false also when a change was refused, which `problem` tells. For
   * just before signing out, which drops what is not saved.
   */
  saveNow: (limitMs: number) => Promise<boolean>;
  /** Used by deleteWithDocuments; call that instead. */
  hold: () => Promise<void>;
  release: () => void;
  /**
   * This document's data was deleted: it is empty on screen and, in browser-only mode, in
   * storage, and its unsaved changes are dropped. Other documents are not touched.
   */
  clear: () => void;
}

const noSubscription = () => () => undefined;
const nothing = () => undefined;

/**
 * One document of the signed-in user, loaded when `needed` is first true or `update` is first
 * called, and kept until the session ends. Call it where the app lives as long as the session
 * (App.tsx), not in the view.
 *
 * A change given to `update` is shown at once and may run again later, on a version that another
 * tab or device saved. So it must:
 * - do nothing when it finds its own result: a save can be stored although its answer was lost, and
 *   when somebody else has changed the document since, nothing else tells that it was. So make ids
 *   before calling `update`, set values rather than flip them, and add a row of its own instead of
 *   adding to a stored amount (as addRecipesToList does). `update` tries the change on its own
 *   result and throws when that changes anything;
 * - never write into its argument, which is frozen, so that is an error too.
 *
 * Known limit: when an answer was lost and another device has saved since, the changes run again on
 * its version. A value set here then replaces the one set there meanwhile on the same row: an item
 * they unchecked is checked again. Rows are not doubled or lost by this.
 */
export function useUserDocument<T>(
  open: OpenDocument<T>,
  { session, captureSession, expireSession }: DocumentSession,
  needed: boolean
): OwnedDocument<T> {
  const [store, setStore] = useState<UserDocumentStore<T> | null>(null);
  // The store is kept until the session ends, so it calls whatever the latest render passed.
  const callbacks = useRef({ captureSession, expireSession });
  useEffect(() => {
    callbacks.current = { captureSession, expireSession };
  });

  const userId = session?.userId;
  const storage = session?.storage;
  useEffect(() => {
    if (userId === undefined || storage === undefined) return;
    // Both must hold: the app's session ends first at sign-out, the API's at a sign-in.
    const isAppSession = callbacks.current.captureSession();
    const isApiSession = captureApiSession();
    const opened = new UserDocumentStore(
      open(storage, userId),
      () => isAppSession() && isApiSession(),
      () => callbacks.current.expireSession()
    );
    setStore(opened);
    return () => {
      opened.close();
      setStore(null);
    };
  }, [open, storage, userId]);

  // Leaving the view saves at once.
  useEffect(() => {
    if (!store || !needed) return;
    store.need();
    return store.flush;
  }, [store, needed]);

  useEffect(() => {
    if (!store) return;
    // On a phone, a hidden page may never run again, and 'pagehide' may not come.
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') store.flush();
      else if (needed) store.need();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', store.flush);
    window.addEventListener('online', store.flush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', store.flush);
      window.removeEventListener('online', store.flush);
    };
  }, [store, needed]);

  // Only while something is unsaved: with this listener, some browsers do not keep the page for Back.
  const unsaved = useSyncExternalStore(store?.subscribe ?? noSubscription, () => store?.getSnapshot().saving ?? false);
  useEffect(() => {
    if (!store || !unsaved) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (store.losesOnLeave()) event.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [store, unsaved]);

  const [none] = useState<DocumentSnapshot<T>>(() => ({
    value: open('browser-local', '').kind.empty,
    status: 'loading',
    saving: false,
    problem: null,
    incomplete: false,
  }));
  // Checked while rendering, so the last user's document is not shown even in the one render
  // between the end of their session and the effect that closes the store.
  const owned = store?.isCurrent() ? store : null;
  const getSnapshot = useCallback(() => owned?.getSnapshot() ?? none, [owned, none]);
  const snapshot = useSyncExternalStore(owned?.subscribe ?? noSubscription, getSnapshot);

  return {
    ...snapshot,
    update: owned?.update ?? nothing,
    reload: owned?.reload ?? nothing,
    saveNow: owned?.saveNow ?? (async () => true),
    hold: owned?.hold ?? (async () => undefined),
    release: owned?.release ?? nothing,
    clear: owned?.clear ?? nothing,
  };
}

/**
 * Runs `deleteData`, which deletes the data of `documents` (only the ones the user chose). They
 * send nothing meanwhile, and a save already under way is waited for. Then they are emptied. When
 * the delete fails they are read again, with their unsaved changes kept, because it may have
 * stopped part-way.
 *
 * Known limit: a save the app gave up on (a timeout) can still arrive after the delete. The API
 * refuses it (412), because the version it was made for is gone, unless it is a document's first
 * save: that one asks for "no document yet", which is true again, and creates the document anew.
 */
export async function deleteWithDocuments<R>(
  documents: readonly Pick<OwnedDocument<unknown>, 'hold' | 'release' | 'clear'>[],
  deleteData: () => Promise<R>
): Promise<R> {
  const isSessionCurrent = captureApiSession();
  try {
    await Promise.all(documents.map((d) => d.hold()));
    // The wait can be long. Whoever is signed in by now did not ask for this.
    if (!isSessionCurrent()) throw new SessionChangedError(false);
    const result = await deleteData();
    // The end of a session empties its documents. By now `clear` would also drop what the app has
    // still to tell the next user (useKitchen).
    if (isSessionCurrent()) for (const d of documents) d.clear();
    return result;
  } catch (err) {
    for (const d of documents) d.release();
    throw err;
  }
}
