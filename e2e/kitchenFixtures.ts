// The set-up for the tests of the meal plan, the shopping list and shared recipes: an empty plan and
// list on a fixed day, a visitor to a shared link, and a second site with Microsoft sign-in.
//
// Every such file imports this one `test`. Playwright keeps a worker, and so the second site, for as
// long as the next file's worker fixtures are these same functions; a copy of microsoftSite in
// another file would be another worker's.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { createServer } from 'vite';
import { test as base } from './fixtures';
import { saveList, savePlan } from './kitchenApi';
import { API_URL, WEB_URL } from './support/servers';
import { PHOTO_HOST, watch, type Traffic } from './traffic';

// A Wednesday: Wednesday to Friday are in one week whether weeks start on Sunday or on Monday.
const TODAY = new Date(2027, 2, 10, 12);
export const WEDNESDAY = '2027-03-10';

interface Visit extends Traffic {
  page: Page;
  context: BrowserContext;
}

/** Example photos are answered here, so no test depends on, or contacts, an outside site. */
async function answerPhotos(context: BrowserContext): Promise<void> {
  await context.route(`https://${PHOTO_HOST}/**`, (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30"/></svg>',
    })
  );
}

async function visitLink(browser: Browser, site: string, token: string): Promise<Visit> {
  const context = await browser.newContext();
  await answerPhotos(context);
  const seen = watch(context);
  const page = await context.newPage();
  await page.goto(`${site}/#share=${token}`);
  return { page, context, ...seen };
}

/** Sets variables for `run` only; undefined before means absent after. */
async function withEnvironment<T>(values: Record<string, string>, run: () => Promise<T>): Promise<T> {
  const before = Object.keys(values).map((key) => [key, process.env[key]] as const);
  Object.assign(process.env, values);
  try {
    return await run();
  } finally {
    for (const [key, value] of before) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const MICROSOFT_SITE_PORT = 5184;

export const test = base.extend<
  { emptyKitchen: void; openLink: (token: string, site?: string) => Promise<Visit> },
  { microsoftSite: string }
>({
  // The shared fixture resets the recipes (and first proves this is the E2E API); this resets the rest.
  emptyKitchen: [
    async ({ api, page }, use) => {
      await savePlan(api, []);
      await saveList(api, []);
      await page.clock.setFixedTime(TODAY);
      await answerPhotos(page.context());
      await use();
    },
    { auto: true },
  ],

  // Opens a shared link as a stranger would: a new browser context, with nobody signed in.
  openLink: async ({ browser }, use) => {
    const visits: Visit[] = [];
    await use(async (token, site = WEB_URL) => {
      const visit = await visitLink(browser, site, token);
      visits.push(visit);
      return visit;
    });
    for (const { context } of visits) await context.close();
  },

  // The site as it is with Microsoft sign-in configured. The run's own site has none, so it has no
  // demo, and "contacts no Microsoft host" would be true there whatever the code did. The tenant
  // is made up: nobody signs in to it.
  microsoftSite: [
    async ({}, use) => {
      const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
      const server = await withEnvironment(
        {
          RECIPE_VAULT_DEV_API_TARGET: API_URL,
          VITE_ENTRA_CLIENT_ID: '00000000-0000-0000-0000-000000000001',
          VITE_ENTRA_AUTHORITY: 'https://recipevault-e2e.ciamlogin.com/',
          VITE_ENTRA_KNOWN_AUTHORITY: 'recipevault-e2e.ciamlogin.com',
          VITE_ENTRA_API_SCOPE: '',
          VITE_API_BASE_URL: '',
        },
        () =>
          createServer({
            root,
            configFile: path.join(root, 'vite.config.ts'),
            // Its own cache: the run's other Vite server is using the usual one.
            cacheDir: path.join(root, 'node_modules', '.vite-e2e-microsoft'),
            logLevel: 'error',
            server: { host: '127.0.0.1', port: MICROSOFT_SITE_PORT, strictPort: true },
          })
      );
      try {
        await server.listen();
        await use(`http://127.0.0.1:${MICROSOFT_SITE_PORT}`);
      } finally {
        await server.close();
      }
    },
    { scope: 'worker', timeout: 60_000 },
  ],
});
