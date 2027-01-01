// What a page asks the network for: recording it, and the hosts and API paths in a recording.
import type { BrowserContext, Request, Response } from '@playwright/test';

// Outside sites the tests' recipes name.
export const PHOTO_HOST = 'photos.example.com';
export const SOURCE_HOST = 'recipes.example.com';

export interface Traffic {
  requests: Request[];
  responses: Response[];
}

export function watch(context: BrowserContext): Traffic {
  const requests: Request[] = [];
  const responses: Response[] = [];
  context.on('request', (request) => requests.push(request));
  context.on('response', (response) => responses.push(response));
  return { requests, responses };
}

/** The hosts a page asked for anything, the site itself left out. */
export function otherHosts(requests: Request[], site: string): string[] {
  const hosts = requests
    .map((request) => new URL(request.url()))
    .filter((url) => url.protocol.startsWith('http') && url.origin !== site)
    .map((url) => url.hostname);
  return [...new Set(hosts)];
}

export const apiPaths = (requests: Request[]) =>
  requests.map((request) => new URL(request.url()).pathname).filter((p) => p === '/api' || p.startsWith('/api/'));

/** The recipes the site's owner made public, and their photos: the whole address after the site's own. */
const PUBLIC_READ = /^\/api\/public\/(recipes|photos\/[0-9a-f]{16})$/;

/**
 * True only for a plain read of public recipes from the site itself: the same request for every visitor,
 * with nothing of theirs in it. The address is compared whole, so one with a query is not.
 */
async function isPublicRead(request: Request, site: string): Promise<boolean> {
  const url = request.url();
  if (request.method() !== 'GET' || request.postDataBuffer() !== null) return false;
  if (!url.startsWith(`${site}/`) || !PUBLIC_READ.test(url.slice(site.length))) return false;
  // All of them: headers() leaves out the cookies.
  const headers = await request.allHeaders();
  return headers['authorization'] === undefined && headers['cookie'] === undefined;
}

/** What the demo asked the API for apart from public recipes, which is to be nothing: method and address. */
export async function demoApiCalls(requests: Request[], site: string): Promise<string[]> {
  const calls: string[] = [];
  for (const request of requests) {
    if (apiPaths([request]).length === 0 || (await isPublicRead(request, site))) continue;
    calls.push(`${request.method()} ${request.url()}`);
  }
  return calls;
}
