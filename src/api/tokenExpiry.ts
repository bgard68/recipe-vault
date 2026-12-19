import { isDomException } from '../utils/errors.ts';

export function decodeJwtExpiry(jwt: string): string | null {
  try {
    const payloadSeg = jwt.split('.')[1];
    if (!payloadSeg) return null;
    const json = atob(payloadSeg.replace(/-/g, '+').replace(/_/g, '/'));
    const payload = JSON.parse(json) as { exp?: number };
    return typeof payload.exp === 'number'
      ? new Date(payload.exp * 1000).toISOString()
      : null;
  } catch (err) {
    // atob throws an InvalidCharacterError DOMException, JSON.parse SyntaxError, and
    // toISOString RangeError (an out-of-range exp) on a malformed token. The expiry is shown
    // in the UI only; the API verifies the token itself, so "unknown" (null) is safe.
    // Anything else is a bug and is rethrown.
    if (
      !(
        err instanceof SyntaxError ||
        err instanceof RangeError ||
        isDomException(err, 'InvalidCharacterError')
      )
    ) {
      throw err;
    }
    return null;
  }
}

/**
 * The expiry to show for the token the app actually sends to the API. MSAL's expiresOn is the
 * ACCESS token's expiry, so it is used only when the access token is the one sent; when the ID
 * token is sent instead, its own exp claim is read, or the UI would show the wrong token's expiry.
 */
export function sentTokenExpiry(
  sendsAccessToken: boolean,
  sentToken: string,
  accessTokenExpiresOn: Date | null | undefined
): string | null {
  if (sendsAccessToken && accessTokenExpiresOn) return accessTokenExpiresOn.toISOString();
  return decodeJwtExpiry(sentToken);
}
