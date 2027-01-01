// The public demo of a site that has Microsoft sign-in: recipes kept in this browser only, with no
// account and no token. All it asks the API for are the owner's public recipes and their photos
// (publicRecipesStore.ts), and it sends nothing of the visitor's. The address `/?demo` is the
// only thing that turns it on, and only at start-up (initializeAuth in authApi.ts), so there is one way
// in and nothing else is stored.
import { DEMO_USER_ID } from '../data/demoRecipes';
import type { AuthSessionState } from '../types/recipe';
import { forgetEntraSignIn } from './authEntra';
import { setCurrentSession } from './authSessionStore';

const DEMO_PARAMETER = 'demo';

/** True for an address with a `demo` parameter. Its value is untrusted and never read. */
export function isDemoLink(): boolean {
  return new URLSearchParams(window.location.search).has(DEMO_PARAMETER);
}

/**
 * Opens the demo by loading the page again. A stored sign-in would win over the demo's address, and
 * the sign-in screen can be showing with one stored (a sign-in that waits for the API to wake up), so
 * it is removed first. The load drops the rest, such as a request still in flight, and the demo can never
 * hold a token.
 */
export function openDemo(): void {
  forgetEntraSignIn();
  window.location.assign(`/?${DEMO_PARAMETER}`);
}

/** Starts the demo session. The storage is fixed here, never taken from the API's health check. */
export function startDemo(): AuthSessionState {
  const session: AuthSessionState = {
    userId: DEMO_USER_ID,
    email: '',
    displayName: 'Demo',
    provider: 'local-preview',
    storage: 'browser-local',
    tokenExpiresAt: null,
  };
  setCurrentSession(session);
  return session;
}

export function isDemoSession(session: AuthSessionState | null): boolean {
  return session?.provider === 'local-preview' && session.userId === DEMO_USER_ID;
}

/** Takes `demo` out of the address, so a reload no longer opens the demo. */
export function removeDemoLink(): void {
  if (!isDemoLink()) return;
  const url = new URL(window.location.href);
  url.searchParams.delete(DEMO_PARAMETER);
  window.history.replaceState(window.history.state, '', url.href);
}
