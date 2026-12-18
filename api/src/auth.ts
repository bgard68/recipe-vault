import type { HttpRequest } from '@azure/functions';
import { getBearerToken, isEntraConfigured, verifyEntraJwt } from './security';
import type { ClientUser } from './types';

const ANONYMOUS_USER: ClientUser = {
  userId: '',
  email: '',
  displayName: 'Guest',
  identityProvider: 'none',
  isAuthenticated: false,
};

/**
 * Resolves the authenticated user strictly from verified identity sources:
 * 1. Microsoft Entra External ID RS256 Bearer JWT (verified via live JWKS endpoint).
 * 2. Explicit local-only dev bypass when `LOCAL_DEV_AUTH_BYPASS=true` AND
 *    `AZURE_FUNCTIONS_ENVIRONMENT=Development` AND not on an Azure host.
 *
 * The `x-ms-client-principal` header is deliberately NOT trusted. This API runs as a
 * standalone Function App that browsers call directly, so that header arrives straight
 * from the caller and anyone could forge it to impersonate a user. Identity comes only
 * from a signature-verified Entra token.
 */
export async function resolveAuthenticatedUser(request: HttpRequest): Promise<ClientUser> {
  // 1. Primary: Microsoft Entra External ID Bearer JWT
  const bearer = getBearerToken(request);
  if (bearer && isEntraConfigured()) {
    const claims = await verifyEntraJwt(bearer);
    if (!claims) return ANONYMOUS_USER;

    return {
      userId: claims.userId,
      email: claims.email,
      displayName: claims.displayName,
      identityProvider: 'entra-external-id',
      tokenExpiresAt: claims.expiresAt,
      isAuthenticated: true,
    };
  }

  // 2. Explicit local-only development bypass. All three conditions must hold, so a
  //    stray LOCAL_DEV_AUTH_BYPASS=true on a hosted deployment cannot open the API:
  //    - the bypass flag itself;
  //    - AZURE_FUNCTIONS_ENVIRONMENT=Development, which only local.settings.json sets
  //      (infra/main.bicep never sets it);
  //    - no WEBSITE_SITE_NAME, which Azure App Service and Functions hosts set.
  const isAzureHost = Boolean(process.env.WEBSITE_SITE_NAME);
  const isLocalDevelopment = process.env.AZURE_FUNCTIONS_ENVIRONMENT === 'Development';
  if (!isAzureHost && isLocalDevelopment && process.env.LOCAL_DEV_AUTH_BYPASS === 'true') {
    return {
      userId: 'local-dev-user',
      email: 'local@recipevault.localhost',
      displayName: 'Local Kitchen',
      identityProvider: 'local-dev',
      isAuthenticated: true,
    };
  }

  return ANONYMOUS_USER;
}
