import { app, type HttpRequest, type HttpResponseInit } from '@azure/functions';
import { resolveAuthenticatedUser } from '../auth';
import { withErrorHandling } from '../http';
import { isEntraConfigured } from '../security';
import { getRecipeStore } from '../store';

function jsonResponse(body: unknown, status = 200): HttpResponseInit {
  return {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
    body: JSON.stringify(body),
  };
}

app.http('authStatus', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'auth/status',
  handler: withErrorHandling('authStatus', async (request: HttpRequest) => {
    const store = getRecipeStore();
    const user = await resolveAuthenticatedUser(request);
    return jsonResponse({
      provider: 'entra-external-id',
      entraConfigured: isEntraConfigured(),
      storage: store.backend,
      authenticated: user.isAuthenticated,
    });
  }),
});

app.http('authMe', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'auth/me',
  handler: withErrorHandling('authMe', async (request: HttpRequest) => {
    const user = await resolveAuthenticatedUser(request);
    if (!user.isAuthenticated) {
      return jsonResponse({ error: 'Authentication required.' }, 401);
    }

    const store = getRecipeStore();
    return jsonResponse({
      storage: store.backend,
      user,
    });
  }),
});
