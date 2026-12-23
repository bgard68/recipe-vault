// "Start again" on the sign-in screen, against the installed MSAL itself rather than the fake client:
// only the network, the pop-up window and Microsoft's answer are scripted. It pins what
// signInWithEntra relies on, so an MSAL update that changes it fails here and not on a user.
import './support/dom.mjs';
import './support/entraEnv.mjs';
import assert from 'node:assert/strict';
import { after, afterEach, beforeEach, test } from 'node:test';
import { PublicClientApplication } from '@azure/msal-browser';
import { getApiBearerToken, replaceMsalClientForTests, signInWithEntra } from '../src/api/authEntra.ts';
import { getCurrentSession } from '../src/api/authSessionStore.ts';

const CLIENT_ID = globalThis.testViteEnv.VITE_ENTRA_CLIENT_ID;
const AUTHORITY = globalThis.testViteEnv.VITE_ENTRA_AUTHORITY;
const realFetch = globalThis.fetch;
const realOpen = window.open;

const json = (body) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
const b64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const seconds = () => Math.floor(Date.now() / 1000);

// MSAL keeps one channel open for as long as the page lives, which would keep Node running too.
const channels = [];
globalThis.BroadcastChannel = class extends BroadcastChannel {
  constructor(name) {
    super(name);
    channels.push(this);
  }
};
after(() => channels.forEach((channel) => channel.close()));

/** The sign-in address each pop-up was sent to, oldest first. */
let popups;
/** The nonce of the sign-in each code belongs to. */
let nonces;
let restoreMsal;

beforeEach(() => {
  popups = [];
  nonces = new Map();
  window.open = () => {
    const popup = { closed: false, focus: () => undefined, close: () => undefined, document: {} };
    popup.location = { assign: (url) => popups.push(new URL(url)) };
    return popup;
  };
  globalThis.fetch = async (url, init) => {
    const address = String(url);
    if (address.endsWith('/api/health')) return json({ storage: 'cosmos' });
    if (address.includes('/.well-known/openid-configuration')) {
      return json({
        issuer: AUTHORITY,
        authorization_endpoint: `${AUTHORITY}/authorize`,
        token_endpoint: `${AUTHORITY}/token`,
        jwks_uri: `${AUTHORITY}/keys`,
      });
    }
    if (address.startsWith(`${AUTHORITY}/token`)) return json(tokensFor(new URLSearchParams(String(init.body)).get('code')));
    throw new TypeError(`The test did not script ${address}`);
  };
  // Without its search for Microsoft's browser extension, which takes seconds here.
  restoreMsal = replaceMsalClientForTests(
    (config) => new PublicClientApplication({ ...config, system: { ...config.system, allowPlatformBroker: false } })
  );
});
afterEach(() => {
  restoreMsal();
  globalThis.fetch = realFetch;
  window.open = realOpen;
});

/** Made-up tokens: MSAL reads them, and only the API would check a signature. The code is the user's name. */
function tokensFor(name) {
  const claims = {
    aud: CLIENT_ID,
    iss: AUTHORITY,
    exp: seconds() + 3600,
    iat: seconds(),
    nonce: nonces.get(name),
    oid: `oid-${name}`,
    sub: `sub-${name}`,
    tid: 'tenant',
    name,
    preferred_username: `${name}@example.test`,
  };
  return {
    token_type: 'Bearer',
    expires_in: 3600,
    scope: 'openid profile email api://recipe-vault-test/access',
    access_token: `access-${name}`,
    id_token: `${b64url({ alg: 'none' })}.${b64url(claims)}.x`,
    client_info: b64url({ uid: name, utid: 'tenant' }),
  };
}

async function popupNumber(count) {
  for (let i = 0; i < 200 && popups.length < count; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(popups.length, count, 'a pop-up was sent to the sign-in page');
  // The wait for its answer starts straight after.
  await new Promise((resolve) => setTimeout(resolve, 20));
  return popups[count - 1];
}

/** Somebody finishes signing in in that pop-up; as MSAL's redirect bridge does (redirect.html). */
async function finish(popup, name) {
  nonces.set(name, popup.searchParams.get('nonce'));
  const state = popup.searchParams.get('state');
  const { id } = JSON.parse(Buffer.from(state.split('|')[0], 'base64').toString('utf8'));
  const channel = new BroadcastChannel(id);
  channel.postMessage({ v: 1, payload: `#${new URLSearchParams({ code: name, state })}` });
  await new Promise((resolve) => setTimeout(resolve, 50));
  channel.close();
}

test('with the installed MSAL, starting again twice still signs in only the person in the last window', async () => {
  const outcomes = [];
  const start = (label) =>
    signInWithEntra().then(
      (session) => outcomes.push(`${label}: ${session.displayName}`),
      (err) => outcomes.push(`${label}: ${err.errorCode ?? err.message}`)
    );

  const first = start('first');
  await popupNumber(1);
  const second = start('second');
  const secondPopup = await popupNumber(2);
  await first;
  assert.deepEqual(outcomes, ['first: interaction_in_progress_cancelled']);

  // The first one's end cleared MSAL's mark, so this one does not cancel the second one's wait.
  const third = start('third');
  const thirdPopup = await popupNumber(3);
  await finish(secondPopup, 'alice');
  await second;
  assert.deepEqual(outcomes.slice(1), ['second: This sign-in was replaced by a newer one.']);
  assert.equal(getCurrentSession(), null, 'nobody is signed in by a window that was given up');
  assert.equal(await getApiBearerToken(), null);

  await finish(thirdPopup, 'bob');
  await third;
  assert.deepEqual(outcomes.slice(2), ['third: bob']);
  assert.equal(getCurrentSession().userId, 'oid-bob');
  assert.equal(await getApiBearerToken(), 'access-bob');
});
