// Shared set-up for the E2E tests: every test starts from the same data, and signs in the way a
// person does on a build without Microsoft sign-in configured.
import { readFileSync } from 'node:fs';
import { test as base, expect, request, type APIRequestContext, type Page } from '@playwright/test';
import { API_URL } from './support/servers';

/** The sample recipes every account starts with: the API's own catalog, not a copy. */
const SAMPLE_RECIPES = JSON.parse(
  readFileSync(
    new URL('../server/src/RecipeVault.Infrastructure/Samples/sample-recipes.json', import.meta.url),
    'utf8'
  )
) as { id: string; title: string }[];

export const SAMPLE_TITLES = SAMPLE_RECIPES.map((r) => r.title);

interface ApiRecipe {
  id: string;
  title: string;
  favorite: boolean;
  rating: number;
  tags: string[];
  imageUrl?: string | null;
  sourceUrl?: string | null;
}

/** The recipes the API holds for the signed-in (local dev) user, straight from the API. */
export async function listRecipes(api: APIRequestContext): Promise<ApiRecipe[]> {
  const res = await api.get('/api/recipes');
  expect(res.status(), await res.text()).toBe(200);
  return ((await res.json()) as { recipes: ApiRecipe[] }).recipes;
}

/**
 * Puts the local dev user's recipes back to exactly the samples: everything else deleted, the
 * samples reset to the original. It first proves it is talking to the E2E API on its local file
 * store as the local dev user, so it can never reset real data.
 */
async function resetToSamples(api: APIRequestContext): Promise<void> {
  const health = await api.get('/api/health');
  expect(health.status()).toBe(200);
  expect(await health.json(), 'the E2E API must use its local file store').toMatchObject({
    storage: 'local-file',
  });

  const me = await api.get('/api/auth/me');
  expect(me.status(), 'the local dev sign-in bypass must be on for the E2E API').toBe(200);
  expect(await me.json()).toMatchObject({
    storage: 'local-file',
    user: { userId: 'local-dev-user', identityProvider: 'local-dev' },
  });

  const sampleIds = new Set(SAMPLE_RECIPES.map((r) => r.id));
  for (const recipe of await listRecipes(api)) {
    if (sampleIds.has(recipe.id)) continue;
    const deleted = await api.delete(`/api/recipes/${encodeURIComponent(recipe.id)}`);
    expect(deleted.status(), await deleted.text()).toBe(200);
  }

  const restored = await api.post('/api/recipes/samples/restore', { data: { mode: 'reset' } });
  expect(restored.status(), await restored.text()).toBe(200);

  const ids = (await listRecipes(api)).map((r) => r.id).sort();
  expect(ids).toEqual([...sampleIds].sort());
}

/** Signs in through the sign-in screen's local preview form and waits for the recipe list. */
export async function signIn(page: Page, displayName = 'E2E Chef'): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Display Name (Local Preview)').fill(displayName);
  await page.getByRole('button', { name: 'Open Local Kitchen Preview' }).click();
  await expect(page.getByRole('heading', { name: `${displayName}'s kitchen notebook` })).toBeVisible();
  // The storage badge proves the app is on the API, not its browser-only fallback.
  await expect(page.getByText('Local API', { exact: true })).toBeVisible();
}

/** The recipe list (the grid of cards). */
export function recipeList(page: Page) {
  return page.getByRole('region', { name: 'Recipes' });
}

/** The button that opens a recipe from its card: its title. */
export function recipeCardTitle(page: Page, title: string) {
  return recipeList(page).getByRole('button', { name: title, exact: true });
}

export const test = base.extend<{ api: APIRequestContext }>({
  // A request context on the API, with the data reset before the test. Automatic, so no test can
  // start from what an earlier one left behind, whatever order they run in.
  api: [
    async ({}, use) => {
      const api = await request.newContext({ baseURL: API_URL });
      await resetToSamples(api);
      await use(api);
      await api.dispose();
    },
    { auto: true },
  ],
});

export { expect };
