import type { HttpRequest } from '@azure/functions';
import { createPublicKey, verify, type JsonWebKey } from 'crypto';

interface OidcDiscoveryDoc {
  issuer: string;
  jwks_uri: string;
}

interface JwkWithKid extends JsonWebKey {
  kid?: string;
  use?: string;
  alg?: string;
}

interface CachedMetadata {
  issuer: string;
  jwksUri: string;
  keys: Map<string, ReturnType<typeof createPublicKey>>;
  fetchedAt: number;
}

export interface VerifiedEntraClaims {
  userId: string;
  email: string;
  displayName: string;
  expiresAt: string;
}

const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour (auto-refreshes earlier if an unknown `kid` arrives)
/**
 * Minimum time between two metadata/JWKS refresh attempts while a cache exists. The `kid` is
 * attacker-controlled, so without this every request carrying an unseen `kid` would trigger
 * two outbound fetches. Entra rotates keys on a scale of weeks, so 5 minutes of delay before a
 * newly rotated key is picked up is harmless.
 */
const MIN_REFRESH_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Oldest a set of signing keys may be and still be used. Normally keys are refreshed every
 * CACHE_TTL_MS; this cap only matters while refreshes keep failing (an Entra outage). Without
 * it, a key Microsoft revoked could stay trusted for the whole outage. Past this age the API
 * fails closed: requests that need a token get a 500 until a refresh succeeds.
 */
const MAX_STALE_MS = 24 * 60 * 60 * 1000;

/**
 * Minimum time between fetch attempts while no keys have ever been fetched (a cold start
 * during an Entra outage). Shorter than MIN_REFRESH_INTERVAL_MS because nobody can sign in
 * until a fetch succeeds, but still bounded so requests cannot turn into a fetch storm.
 */
const COLD_START_RETRY_MS = 30 * 1000;
const CLOCK_SKEW_SECONDS = 60;

let metadataCache: CachedMetadata | null = null;
let lastRefreshAttemptAt = 0;
let refreshInFlight: Promise<CachedMetadata> | null = null;

function base64UrlDecode(input: string): string {
  return Buffer.from(input, 'base64url').toString('utf8');
}

/**
 * Decodes one JWT segment as JSON. Returns null when the segment is not JSON, which means
 * the token is malformed and the caller is simply unauthenticated. Buffer's base64url decode
 * never throws, so JSON.parse's SyntaxError is the only expected error; anything else is
 * rethrown rather than hidden.
 */
function parseJsonSegment<T>(segment: string): T | null {
  try {
    return JSON.parse(base64UrlDecode(segment)) as T;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

export function getBearerToken(request: HttpRequest): string | null {
  const header = request.headers.get('authorization');
  if (!header) return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() ?? null;
}

export function isEntraConfigured(): boolean {
  return Boolean(
    process.env.ENTRA_AUTHORITY?.trim() && process.env.ENTRA_CLIENT_ID?.trim()
  );
}

function getNormalizedAuthority(): string {
  const raw = process.env.ENTRA_AUTHORITY?.trim() ?? '';
  return raw.replace(/\/+$/, '');
}

function getAllowedAudiences(): Set<string> {
  const set = new Set<string>();
  const clientId = process.env.ENTRA_CLIENT_ID?.trim();
  const apiAudience = process.env.ENTRA_API_AUDIENCE?.trim();
  if (clientId) {
    set.add(clientId);
    set.add(`api://${clientId}`);
  }
  if (apiAudience) {
    set.add(apiAudience);
  }
  return set;
}

async function fetchMetadata(authority: string): Promise<CachedMetadata> {
  const discoveryUrl = `${authority}/.well-known/openid-configuration`;
  const discoveryRes = await fetch(discoveryUrl);
  if (!discoveryRes.ok) {
    throw new Error(`Failed to fetch Entra OIDC discovery (${discoveryRes.status}).`);
  }
  const discovery = (await discoveryRes.json()) as OidcDiscoveryDoc;

  const jwksRes = await fetch(discovery.jwks_uri);
  if (!jwksRes.ok) {
    throw new Error(`Failed to fetch Entra JWKS (${jwksRes.status}).`);
  }
  const jwks = (await jwksRes.json()) as { keys?: JwkWithKid[] };

  const keys = new Map<string, ReturnType<typeof createPublicKey>>();
  for (const jwk of jwks.keys ?? []) {
    if (!jwk.kid || jwk.kty !== 'RSA') continue;
    try {
      const keyObj = createPublicKey({ key: jwk, format: 'jwk' });
      keys.set(jwk.kid, keyObj);
    } catch {
      // createPublicKey throws for a JWK entry it cannot import (malformed or an unsupported
      // key type). Skipping that one entry is correct: the other keys stay usable, and a token
      // signed by the skipped key simply fails to find its `kid` and is treated as unsigned.
    }
  }

  return {
    issuer: discovery.issuer,
    jwksUri: discovery.jwks_uri,
    keys,
    fetchedAt: Date.now(),
  };
}

function isTooStale(metadata: CachedMetadata): boolean {
  return Date.now() - metadata.fetchedAt > MAX_STALE_MS;
}

function canRefresh(): boolean {
  return Date.now() - lastRefreshAttemptAt >= MIN_REFRESH_INTERVAL_MS;
}

/** One fetch at a time: concurrent callers share the refresh already in progress. */
function refreshMetadata(authority: string): Promise<CachedMetadata> {
  if (!refreshInFlight) {
    lastRefreshAttemptAt = Date.now();
    refreshInFlight = fetchMetadata(authority)
      .then((fresh) => {
        metadataCache = fresh;
        return fresh;
      })
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return refreshInFlight;
}

/**
 * Refreshes the metadata, falling back to the previous cache when the refresh fails
 * (stale-if-error). Throws when there is no cache at all, or the cache is older than
 * MAX_STALE_MS: then the outage must surface as a server error, not as "signed out".
 */
async function loadMetadata(authority: string): Promise<CachedMetadata> {
  try {
    return await refreshMetadata(authority);
  } catch (error) {
    // fetchMetadata throws on a network failure, a non-2xx response or an unparseable body.
    // With a previous cache those keys are still Entra's real keys, so carrying on with them
    // is correct and stays fail-closed: every token is still signature-checked. Without a
    // cache there is nothing to fall back on, so the error is rethrown unchanged.
    // Keys older than MAX_STALE_MS are not reused either: the error is rethrown unchanged.
    if (!metadataCache || isTooStale(metadataCache)) throw error;
    // Read in Application Insights (console output is collected as traces in Azure Functions).
    console.warn('Entra metadata refresh failed; using cached signing keys.', error);
    return metadataCache;
  }
}

async function getSigningKey(
  authority: string,
  kid: string
): Promise<{ key: ReturnType<typeof createPublicKey>; issuer: string } | null> {
  let metadata = metadataCache;
  if (!metadata) {
    // Nothing cached yet. Join a fetch already in progress, or start one, but after a failed
    // attempt wait COLD_START_RETRY_MS before the next: until then requests fail at once.
    if (!refreshInFlight && Date.now() - lastRefreshAttemptAt < COLD_START_RETRY_MS) {
      throw new Error('Entra signing keys are not available yet: the last fetch failed.');
    }
    metadata = await loadMetadata(authority);
  } else if (Date.now() - metadata.fetchedAt > CACHE_TTL_MS && canRefresh()) {
    metadata = await loadMetadata(authority);
  }

  // Covers the rate-limited path too, where no refresh was attempted above.
  if (isTooStale(metadata)) {
    throw new Error('Entra signing keys are past their maximum age and could not be refreshed.');
  }

  let key = metadata.keys.get(kid);
  if (!key && canRefresh()) {
    // Key rotation support: refresh once for an unseen `kid`, but at most once per
    // MIN_REFRESH_INTERVAL_MS, since the `kid` comes from the (untrusted) token.
    metadata = await loadMetadata(authority);
    key = metadata.keys.get(kid);
  }

  if (!key) return null;
  return { key, issuer: metadata.issuer };
}

/**
 * Cryptographically verifies a Microsoft Entra External ID OIDC JWT (ID or Access token)
 * against the tenant's live JWKS endpoint using Node's built-in `crypto` (zero extra deps).
 *
 * Returns null for any token that is malformed, unsigned, expired or for another
 * audience/issuer. Throws if the tenant's OIDC metadata or JWKS cannot be fetched and no
 * previously fetched keys under MAX_STALE_MS old are cached, so an
 * Entra outage surfaces as a server error instead of silently treating every caller as
 * signed out. (crypto.verify returns false, not throws, on a malformed signature.)
 */
export async function verifyEntraJwt(token: string): Promise<VerifiedEntraClaims | null> {
  const authority = getNormalizedAuthority();
  if (!authority) return null;

  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerSeg, payloadSeg, sigSeg] = parts;
  if (!headerSeg || !payloadSeg || !sigSeg) return null;

  const header = parseJsonSegment<{ alg?: string; kid?: string; typ?: string }>(headerSeg);
  if (!header || header.alg !== 'RS256' || !header.kid) return null;

  const signing = await getSigningKey(authority, header.kid);
  if (!signing) return null;

  const signedData = Buffer.from(`${headerSeg}.${payloadSeg}`, 'utf8');
  const signature = Buffer.from(sigSeg, 'base64url');
  const isValidSig = verify('RSA-SHA256', signedData, signing.key, signature);
  if (!isValidSig) return null;

  const payload = parseJsonSegment<{
    iss?: string;
    aud?: string | string[];
    exp?: number;
    nbf?: number;
    oid?: string;
    sub?: string;
    email?: string;
    preferred_username?: string;
    emails?: string[];
    name?: string;
  }>(payloadSeg);
  if (!payload) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp + CLOCK_SKEW_SECONDS <= nowSec) {
    return null;
  }
  if (typeof payload.nbf === 'number' && payload.nbf - CLOCK_SKEW_SECONDS > nowSec) {
    return null;
  }

  // Strict issuer check (matches Entra discovery issuer or configured authority)
  const normalizedIss = (payload.iss ?? '').replace(/\/+$/, '');
  const expectedIss = signing.issuer.replace(/\/+$/, '');
  if (normalizedIss !== expectedIss && normalizedIss !== authority) {
    return null;
  }

  // Strict audience check
  const allowedAuds = getAllowedAudiences();
  const tokenAuds = Array.isArray(payload.aud)
    ? payload.aud
    : typeof payload.aud === 'string'
    ? [payload.aud]
    : [];
  if (!tokenAuds.some((a) => allowedAuds.has(a))) {
    return null;
  }

  const userId = payload.oid || payload.sub;
  if (!userId) return null;

  const email =
    payload.email ||
    payload.preferred_username ||
    (Array.isArray(payload.emails) ? payload.emails[0] : '') ||
    '';
  const displayName = payload.name || email.split('@')[0] || 'Chef';

  return {
    userId,
    email,
    displayName,
    expiresAt: new Date(payload.exp * 1000).toISOString(),
  };
}
