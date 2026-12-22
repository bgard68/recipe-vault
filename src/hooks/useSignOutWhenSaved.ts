import { useCallback, useEffect, useRef, useState } from 'react';
import { unsavedMessage, droppedMessage } from '../utils/kitchenMessages';
import type { DocumentSession, OwnedDocument } from './useUserDocument';

/** How long signing out waits for a save. */
const SIGN_OUT_WAIT_MS = 3_000;

type SavedDocument = Pick<OwnedDocument<unknown>, 'saving' | 'problem' | 'saveNow'>;

interface UseSignOutWhenSavedOptions {
  auth: DocumentSession & { isDemo: boolean };
  mealPlan: SavedDocument;
  shoppingList: SavedDocument;
  notify: (message: string) => void;
}

/** A sign-out whose wait is over, to be decided on by what the documents say now. */
interface Waited {
  isSessionCurrent: () => boolean;
  signOut: () => Promise<void>;
  /** The documents that had something to save. */
  waitedFor: { name: string; problem: string | null }[];
}

/**
 * Signing out drops what is not saved. So a save first gets a moment to finish, and when it does
 * not, the user is told and stays signed in. Signing out again then leaves at once, without the
 * change: a browser may block Microsoft's pop-up long after the click.
 */
export function useSignOutWhenSaved({ auth, mealPlan, shoppingList, notify }: UseSignOutWhenSavedOptions) {
  /** Set while a sign-out waits: whether the session it was asked in is still current. */
  const waiting = useRef<(() => boolean) | null>(null);
  const [waited, setWaited] = useState<Waited | null>(null);
  /** How many changes the user has made, and how many there were when last warned. */
  const changes = useRef(0);
  const warnedAt = useRef<number | null>(null);
  const documents = [
    { name: 'meal plan', document: mealPlan },
    { name: 'shopping list', document: shoppingList },
  ];

  /** Call for every change to a document, so that a change made after the warning is asked about. */
  const noteChange = useCallback(() => {
    changes.current += 1;
  }, []);

  const signOutWhenSaved = async (signOut: () => Promise<void>) => {
    if (waiting.current?.()) return;
    // `saving` stays true for a change whose save failed, also when it is not tried again.
    const unsaved = documents.filter(({ document }) => document.saving);
    if (unsaved.length === 0 || warnedAt.current === changes.current) {
      await signOut();
      return;
    }
    const isSessionCurrent = auth.captureSession();
    waiting.current = isSessionCurrent;
    const waitedFor = unsaved.map(({ name, document }) => ({ name, problem: document.problem }));
    await Promise.all(unsaved.map(({ document }) => document.saveNow(SIGN_OUT_WAIT_MS)));
    // The session expired meanwhile; whoever is signed in by now did not ask to leave.
    if (!isSessionCurrent()) return;
    waiting.current = null;
    setWaited({ isSessionCurrent, signOut, waitedFor });
  };

  // In an effect, because only a new render has the documents as they are now. saveNow's own answer
  // is not enough: it does not know of a change made since, and it is false also for a change that
  // was refused before this sign-out, which the user was told already.
  useEffect(() => {
    if (!waited) return;
    setWaited(null);
    if (!waited.isSessionCurrent()) return;
    const unsaved = documents.filter(({ document }) => document.saving).map(({ name }) => name);
    if (unsaved.length > 0) {
      warnedAt.current = changes.current;
      notify(unsavedMessage(unsaved, auth.isDemo));
      return;
    }
    const dropped = documents.find(({ name, document }) =>
      waited.waitedFor.some((before) => before.name === name && document.problem !== null && document.problem !== before.problem)
    );
    if (dropped) {
      notify(droppedMessage(dropped.document.problem ?? '', auth.isDemo));
      return;
    }
    // endSession handles its own errors.
    void waited.signOut();
  }, [waited]);

  return { signOutWhenSaved, noteChange };
}
