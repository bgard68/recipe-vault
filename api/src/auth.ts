import type { HttpRequest } from '@azure/functions';
import { getBearerToken, isEntraConfigured, verifyEntraJwt } from './security';
import type { ClientUser } from './types';

interface StaticWebAppsPrincipal {
  identityProvider?: string;
  userId?: string;
  userDetails?: string;
  userRoles?: string[];
}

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
 * 2. Optional Azure Static Web Apps Built-in Auth (`x-ms-client-principal`).
 * 3. Explicit local-only dev bypass when `LOCAL_DEV_AUTH_BYPASS=true` AND not in Azure prod.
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

  // 2. Optional secondary: Azure Static Web Apps Built-in Auth
  const swaHeader = request.headers.get('x-ms-client-principal');
  if (swaHeader) {
    try {
      const decoded = Buffer.from(swaHeader, 'base64').toString('utf8');
      const principal = JSON.parse(decoded) as StaticWebAppsPrincipal;
      if (principal.userId && principal.userRoles?.includes('authenticated')) {
        return {
          userId: `swa-${principal.userId}`,
          email: principal.userDetails ?? '',
          displayName: principal.userDetails || 'Chef',
          identityProvider: 'swa',
          isAuthenticated: true,
        };
      }
    } catch {
      // Ignore malformed principal header.
    }
  }

  // 3. Explicit local-only development bypass (never active in Azure App Service/SWA prod)
  const isAzureProd = Boolean(process.env.WEBSITE_SITE_NAME);
  if (!isAzureProd && process.env.LOCAL_DEV_AUTH_BYPASS === 'true') {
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
