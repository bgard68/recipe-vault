import { useEffect, useState } from 'react';
import { captureApiSession } from '../api/authSessionStore';
import { loadCanPublish } from '../api/publicationsApi';
import type { AuthSessionState } from '../types/recipe';
import { reportError } from '../utils/errors';

/**
 * Whether the signed-in user may make recipes public: false until the API has said so, and always when
 * recipes are kept in this browser (the demo, the local preview). Asks once per session, so call it in one
 * place and pass the answer on. It only decides what to show; the API checks every request itself.
 */
export function useCanPublish(session: AuthSessionState | null): boolean {
  const userId = session && session.storage !== 'browser-local' ? session.userId : null;
  const [allowedFor, setAllowedFor] = useState<string | null>(null);

  useEffect(() => {
    if (userId === null) return;
    const controller = new AbortController();
    const { signal } = controller;
    const isSessionCurrent = captureApiSession();
    const ask = async () => {
      try {
        const allowed = await loadCanPublish({ signal, isSessionCurrent });
        if (allowed && !signal.aborted && isSessionCurrent()) setAllowedFor(userId);
      } catch (err) {
        // Signed out or closed meanwhile: nobody waits for the answer.
        if (signal.aborted || !isSessionCurrent()) return;
        // Not shown: nearly every user may not publish and must not hear of it. The owner's screens stay
        // away until the page is loaded again.
        reportError('Ask who may make recipes public', err);
      }
    };
    void ask();
    return () => {
      controller.abort();
      setAllowedFor(null);
    };
  }, [userId]);

  return userId !== null && allowedFor === userId;
}
