// The installed MSAL itself, with only its surroundings scripted: the network, the pop-up window and
// Microsoft's answers. For tests of what MSAL stores and clears, which a fake client cannot show.
// Import dom.mjs and entraEnv.mjs first. Every token here is made up; MSAL reads them and checks no
// signature.
import assert from 'node:assert/strict';
import { after } from 'node:test';
import { PublicClientApplication } from '@azure/msal-browser';
import { replaceMsalClientForTests } from '../../src/api/authEntra.ts';

const CLIENT_ID = globalThis.testViteEnv.VITE_ENTRA_CLIENT_ID;
const AUTHORITY = globalThis.testViteEnv.VITE_ENTRA_AUTHORITY;

export const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const b64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const seconds = () => Math.floor(Date.now() / 1000);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// MSAL keeps one channel open for as long as the page lives, which would keep Node running too.
const channels = [];
globalThis.BroadcastChannel = class extends BroadcastChannel {
  constructor(name) {
    super(name);
    channels.push(this);
  }
};
after(() => channels.forEach((channel) => channel.close()));

/** The answer to a sign-in or a renewal, for the person of that name. */
function tokensFor(name, nonce) {
  const claims = {
    aud: CLIENT_ID,
    iss: AUTHORITY,
    exp: seconds() + 3600,
    iat: seconds(),
    nonce,
    oid: `oid-${name}`,
    sub: `sub-${name}`,
    tid: 'tenant',
    name,
    // MSAL sends it along when that account signs out.
    login_hint: `hint-${name}`,
    preferred_username: `${name}@example.test`,
  };
  return {
    token_type: 'Bearer',
    expires_in: 3600,
    scope: 'openid profile email api://recipe-vault-test/access',
    access_token: `access-${name}`,
    refresh_token: `refresh-${name}`,
    id_token: `${b64url({ alg: 'none' })}.${b64url(claims)}.x`,
    client_info: b64url({ uid: name, utid: 'tenant' }),
  };
}

/** Puts the real MSAL behind the app, and answers for Microsoft until `restore` is called. */
export function scriptMicrosoft() {
  const realFetch = globalThis.fetch;
  const realOpen = window.open;
  const nonces = new Map();
  let restoreMsal = () => undefined;

  const microsoft = {
    /** The address each pop-up was sent to, oldest first. */
    popups: [],
    /** Called as each pop-up opens; return false to block it. */
    onOpen: () => true,
    /** The app's own API: (url, init) => Response. */
    api: () => json({ storage: 'cosmos' }),
    /** The answer to a silent renewal of the person's refresh token. */
    renew: (name) => json(tokensFor(name)),
    /** A page load: MSAL and this app's memory start again, and the tab's storage stays. */
    load() {
      restoreMsal();
      // Without its search for Microsoft's browser extension, which takes seconds here, and with a
      // short wait for its hidden frame (10 seconds by default), which nothing answers here.
      const system = { allowPlatformBroker: false, iframeBridgeTimeout: 200 };
      restoreMsal = replaceMsalClientForTests(
        (config) => new PublicClientApplication({ ...config, system: { ...config.system, ...system } })
      );
    },
    /** The pop-up with that number (from 1), once it was sent to Microsoft. */
    async popup(number) {
      for (let i = 0; i < 200 && microsoft.popups.length < number; i += 1) await wait(10);
      assert.equal(microsoft.popups.length, number, 'the number of pop-ups sent to Microsoft');
      // The wait for its answer starts straight after.
      await wait(20);
      return microsoft.popups[number - 1];
    },
    /** Somebody finishes that pop-up, signing in as `name` or signing out; as redirect.html does. */
    async finish(popup, name) {
      const state = popup.searchParams.get('state');
      if (name) nonces.set(name, popup.searchParams.get('nonce'));
      const { id } = JSON.parse(Buffer.from(state.split('|')[0], 'base64').toString('utf8'));
      const channel = new BroadcastChannel(id);
      channel.postMessage({ v: 1, payload: `#${new URLSearchParams(name ? { code: name, state } : { state })}` });
      await wait(50);
      channel.close();
    },
    restore() {
      restoreMsal();
      globalThis.fetch = realFetch;
      window.open = realOpen;
    },
  };

  window.open = () => {
    if (!microsoft.onOpen()) return null;
    const popup = { closed: false, focus: () => undefined, close: () => undefined, document: {} };
    popup.location = { assign: (url) => microsoft.popups.push(new URL(url)) };
    return popup;
  };
  globalThis.fetch = async (url, init) => {
    const address = String(url);
    if (address.includes('/.well-known/openid-configuration')) {
      return json({
        issuer: AUTHORITY,
        authorization_endpoint: `${AUTHORITY}/authorize`,
        token_endpoint: `${AUTHORITY}/token`,
        end_session_endpoint: `${AUTHORITY}/logout`,
        jwks_uri: `${AUTHORITY}/keys`,
      });
    }
    if (address.startsWith(`${AUTHORITY}/token`)) {
      const form = new URLSearchParams(String(init.body));
      const refreshToken = form.get('refresh_token');
      if (refreshToken) return microsoft.renew(refreshToken.replace('refresh-', ''));
      return json(tokensFor(form.get('code'), nonces.get(form.get('code'))));
    }
    return microsoft.api(address, init);
  };
  microsoft.load();
  return microsoft;
}
