import type { HttpHandler, HttpRequest, InvocationContext } from '@azure/functions';

/**
 * Wraps an HTTP handler so an unexpected error becomes a generic JSON 500 instead of the
 * host's default response. The error (with its stack) is logged via `context.error`, which
 * Azure Functions sends to Application Insights; the client gets no message, stack or URL.
 * Expected failures (bad input, missing auth, not found) are returned by the handler itself
 * as 4xx responses and never reach the catch.
 */
export function withErrorHandling(name: string, handler: HttpHandler): HttpHandler {
  return async (request: HttpRequest, context: InvocationContext) => {
    try {
      return await handler(request, context);
    } catch (error) {
      // Anything a handler throws is by definition unexpected (store outage, Entra outage,
      // a bug). It is logged in full here and answered with a fixed body, so no detail leaks.
      context.error(`Unhandled error in ${name}`, { invocationId: context.invocationId, error });
      return {
        status: 500,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({ error: 'Internal server error.' }),
      };
    }
  };
}
