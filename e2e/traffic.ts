// What a page asks the network for: recording it, and the hosts and API paths in a recording.
import type { BrowserContext, Request, Response } from '@playwright/test';

// Outside sites the tests' recipes name.
export const PHOTO_HOST = 'photos.example.com';
export const SOURCE_HOST = 'recipes.example.com';

// The page's web fonts, as on every page of the site.
export const FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];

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
