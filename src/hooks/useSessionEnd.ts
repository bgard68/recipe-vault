import { useEffect, useRef } from 'react';

/**
 * Runs `cleanUp` whenever a signed-in session ends, however it ended: sign-out, an expiry found
 * by a list load, or another person taking its place. It follows the session itself, so no way of
 * ending one can skip the clean-up. Renewing the token keeps the user, so it runs nothing.
 *
 * It is an effect's clean-up because React runs those before any new effect: when one user
 * directly replaces another, the old list is dropped before the new user's load starts.
 */
export function useSessionEnd(userId: string | undefined, cleanUp: () => void) {
  const latest = useRef(cleanUp);
  useEffect(() => {
    latest.current = cleanUp;
  });

  useEffect(() => {
    if (userId === undefined) return;
    return () => latest.current();
  }, [userId]);
}
