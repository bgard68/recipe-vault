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
const CLOCK_SKEW_SECONDS = 60;

let metadataCache: CachedMetadata | null = null;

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

async function getSigningKey(
  authority: string,
  kid: string
): Promise<{ key: ReturnType<typeof createPublicKey>; issuer: string } | null> {
  const isStale = !metadataCache || Date.now() - metadataCache.fetchedAt > CACHE_TTL_MS;
  if (isStale) {
    metadataCache = await fetchMetadata(authority);
  }

  let key = metadataCache?.keys.get(kid);
  if (!key) {
    // Key rotation support: refresh JWKS once immediately when an unseen `kid` arrives.
    metadataCache = await fetchMetadata(authority);
    key = metadataCache.keys.get(kid);
  }

  if (!key || !metadataCache) return null;
  return { key, issuer: metadataCache.issuer };
}

/**
 * Cryptographically verifies a Microsoft Entra External ID OIDC JWT (ID or Access token)
 * against the tenant's live JWKS endpoint using Node's built-in `crypto` (zero extra deps).
 *
 * Returns null for any token that is malformed, unsigned, expired or for another
 * audience/issuer. Throws if the tenant's OIDC metadata or JWKS cannot be fetched, so an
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
