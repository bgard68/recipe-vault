// What sign-in leaves in this tab's sessionStorage, and how it is taken out again. MSAL writes the
// account and its tokens there itself, as plain text (see getMsal in entraClient.ts). The app adds only
// a random id for each sign-in, which a duplicated tab copies along with the rest: it lets signing out
// in one of them end the others (see authOtherTabs.ts), and says nothing about the user.
//
// The storage is cleared here directly, not through MSAL's clearCache: that one is asynchronous, so a
// page about to load another address could be gone first, and it fails on the damaged data it should
// remove. test/staySignedIn.test.mjs holds these names against the installed MSAL.
import { newIdempotencyKey as newRandomId } from './idempotencyKey';

const SIGN_IN_ID_KEY = 'recipe-vault.sign-in-id.v1';

/** MSAL's mark that a pop-up is open. */
const POPUP_OPEN_KEY = 'msal.interaction.status';

/** Every name MSAL uses has its own prefix or the app's client id in it, as in MSAL's own clear(). */
function isSignInKey(key: string, clientId: string): boolean {
  return key === SIGN_IN_ID_KEY || key.startsWith('msal.') || (clientId !== '' && key.includes(clientId));
}

/** Runs `use` on the tab's storage; undefined when the browser blocks it. */
function withStorage<T>(use: (storage: Storage) => T): T | undefined {
  try {
    return use(window.sessionStorage);
  } catch (err) {
    // A browser that blocks site data throws a DOMException on any use of sessionStorage. MSAL then
    // keeps the sign-in in memory, so there is nothing stored to find or remove, and the user is
    // signed in until the page is reloaded. Anything else is a bug and is rethrown.
    if (!(err instanceof DOMException)) throw err;
    return undefined;
  }
}

/** Removes the account, its tokens and the sign-in id from this tab, at once. */
export function forgetStoredSignIn(clientId: string): void {
  withStorage((storage) => {
    const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i) ?? '');
    for (const key of keys) if (isSignInKey(key, clientId)) storage.removeItem(key);
  });
}

/**
 * Removes MSAL's mark of an open pop-up. Only for a page that has just loaded: the page that opened
 * the pop-up is gone, and with the mark left behind MSAL would refuse every later renewal pop-up.
 */
export function forgetUnfinishedPopup(): void {
  withStorage((storage) => storage.removeItem(POPUP_OPEN_KEY));
}

/** Gives the sign-in that was just made an id of its own. */
export function startSignInId(): void {
  withStorage((storage) => storage.setItem(SIGN_IN_ID_KEY, newRandomId()));
}

/** The id of the sign-in stored in this tab, or null. */
export function storedSignInId(): string | null {
  return withStorage((storage) => storage.getItem(SIGN_IN_ID_KEY)) ?? null;
}
