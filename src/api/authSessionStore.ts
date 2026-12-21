// The signed-in session as the API layer knows it, one per page. Entra sign-in (authEntra.ts)
// and local preview (authLocalPreview.ts) both set it; recipesLocal.ts reads the user id from it.
import type { AuthSessionState } from '../types/recipe';

let currentSession: AuthSessionState | null = null;

export function getCurrentSession(): AuthSessionState | null {
  return currentSession;
}

export function setCurrentSession(session: AuthSessionState | null): void {
  currentSession = session;
}
