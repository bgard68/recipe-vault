import { useEffect, useRef, useState } from 'react';
import type { DocumentSession } from './useUserDocument';

/** Told once when the sign-in is refused behind the open recipe form. */
export const EXPIRED_WHILE_EDITING_MESSAGE =
  'Your session may have expired. Your recipe is still open: try to save it. If you close it without saving, you may have to sign in again.';

interface UseExpiryWhileEditingOptions {
  auth: Pick<DocumentSession, 'captureSession' | 'expireSession'>;
  /** The recipe form is on screen, which it also is while it saves. */
  formOpen: boolean;
}

/** An expiry not acted on yet, and whether the session it was found in is still current. */
interface HeldExpiry {
  isSessionCurrent: () => boolean;
}

/**
 * Ends the session for a 401 on something the app read by itself, but not while the recipe form is
 * open: that would close it with everything typed in it. The session then ends when the form
 * closes, unless a save has shown meanwhile that the sign-in works.
 *
 * Only for such reads. A sign-out, or a 401 on what the user asked for, ends the session at once.
 */
export function useExpiryWhileEditing({ auth, formOpen }: UseExpiryWhileEditingOptions) {
  const [held, setHeld] = useState<HeldExpiry | null>(null);
  // A read ends long after the render that started it, so it needs what is on screen then.
  const latest = useRef({ formOpen, held });
  useEffect(() => {
    latest.current = { formOpen, held };
  });

  const expireSession = () => {
    if (!latest.current.formOpen) auth.expireSession();
    else if (!latest.current.held?.isSessionCurrent()) setHeld({ isSessionCurrent: auth.captureSession() });
  };

  /** The form was saved, so the API accepts the sign-in again; or the session has ended. */
  const forgetExpiry = () => setHeld(null);

  useEffect(() => {
    if (!held || formOpen) return;
    setHeld(null);
    if (held.isSessionCurrent()) auth.expireSession();
  }, [held, formOpen]);

  return { expireSession, forgetExpiry, isHeld: held !== null };
}
