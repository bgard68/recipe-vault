// A stand-in for MSAL's client, for replaceMsalClientForTests in src/api/authEntra.ts. It records
// each call and answers from the given methods; anything a test did not script rejects. Errors are
// MSAL's own classes, because the code under test tells them apart with instanceof.
import { AuthError, InteractionRequiredAuthError } from '@azure/msal-browser';

export function account(name) {
  return {
    homeAccountId: `${name}.tenant`,
    localAccountId: name,
    environment: 'login.example.test',
    tenantId: 'tenant',
    username: `${name}@example.test`,
    name,
    idTokenClaims: { oid: `oid-${name}`, email: `${name}@example.test` },
  };
}

/** A token result for the account. The two tokens differ, so a test can tell which was used. */
export function tokenResult(who, tag = 'first') {
  return {
    account: who,
    accessToken: `access-${who.name}-${tag}`,
    idToken: `id-${who.name}-${tag}`,
    expiresOn: new Date('2030-01-01T00:00:00.000Z'),
  };
}

export const interactionRequired = () => new InteractionRequiredAuthError('interaction_required', 'test');
export const popupBlocked = () => new AuthError('popup_window_error', 'test');

export function fakeMsal(methods = {}) {
  const calls = [];
  const configs = [];
  const method = (name) => async (request) => {
    calls.push({ name, request });
    if (!methods[name]) throw new Error(`The test did not script ${name}`);
    return methods[name](request);
  };
  return {
    calls,
    configs,
    callsTo: (name) => calls.filter((c) => c.name === name),
    /** Change an answer partway through a test. */
    script: (changes) => Object.assign(methods, changes),
    create: (config) => {
      configs.push(config);
      return {
        initialize: async () => undefined,
        getAllAccounts: () => [],
        // An account a test says MSAL holds at start-up is the one that was signed in.
        getActiveAccount() {
          return this.getAllAccounts()[0] ?? null;
        },
        setActiveAccount: () => undefined,
        clearCache: async () => undefined,
        loginPopup: method('loginPopup'),
        logoutPopup: method('logoutPopup'),
        acquireTokenSilent: method('acquireTokenSilent'),
        acquireTokenPopup: method('acquireTokenPopup'),
      };
    },
  };
}
