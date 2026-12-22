// Deleting part of one's data from the account window, end to end (see playwright.config.ts).
// Written from the agreed rules, not from the components, so a failure here means the app and the
// agreement differ.
import type { APIRequestContext } from '@playwright/test';
import { expect, listRecipes, recipeCardTitle, SAMPLE_TITLES, signIn } from './fixtures';
import { createRecipe, linkStatus, listItem, planEntry, saveList, savePlan, storedList, storedPlan } from './kitchenApi';
import { test, WEDNESDAY } from './kitchenFixtures';
import { deleteMyData, message, openView } from './views';
import { DEAD_LINK } from './words';

async function shareThroughApi(api: APIRequestContext, recipeId: string): Promise<string> {
  const res = await api.post(`/api/recipes/${encodeURIComponent(recipeId)}/share`);
  expect(res.status(), await res.text()).toBe(200);
  return ((await res.json()) as { token: string }).token;
}

// Each is a whole journey with several reloads, so it gets longer than the configured 30 seconds.
test.describe.configure({ timeout: 60_000 });

test('only the chosen parts are deleted, and deleting recipes ends their shared links', async ({ page, api, openLink }) => {
  const soup = await createRecipe(api, 'E2E Kale Soup', [['200', 'g', 'kale']]);
  await savePlan(api, [planEntry('e2e-1', WEDNESDAY, soup, 2)]);
  await saveList(api, [listItem('e2e-1', 'candles')]);
  const soupLink = await shareThroughApi(api, soup.id);
  expect(await linkStatus(api, soupLink)).toBe(200);
  await signIn(page);
  await expect(recipeCardTitle(page, soup.title)).toBeVisible();

  // The shopping list alone: recipes, plan and link stay.
  await deleteMyData(page, 'account', ['Shopping list'], 'Delete shopping list');
  await expect(message(page, 'Deleted your shopping list')).toBeVisible();
  expect(await storedList(api)).toEqual([]);
  expect(await storedPlan(api)).toHaveLength(1);
  expect(await listRecipes(api)).toHaveLength(SAMPLE_TITLES.length + 1);
  expect(await linkStatus(api, soupLink)).toBe(200);
  await expect(recipeCardTitle(page, soup.title)).toBeVisible();
  await expect((await openView(page, 'Shopping list')).getByText('candles')).toHaveCount(0);
  await expect((await openView(page, 'Meal plan')).getByText(soup.title)).toBeVisible();

  // The recipes alone: their links end; the plan keeps its titles and the list its items.
  await saveList(api, [listItem('e2e-2', 'napkins')]);
  await page.reload();
  await openView(page, 'Recipes');
  await expect(recipeCardTitle(page, soup.title)).toBeVisible();
  await deleteMyData(page, 'account', ['Recipes'], 'Delete recipes');
  await expect(message(page, `Deleted ${SAMPLE_TITLES.length + 1} recipes`)).toBeVisible();
  expect(await listRecipes(api)).toEqual([]);
  await expect((await openLink(soupLink)).page.getByText(DEAD_LINK)).toBeVisible();
  await page.reload();
  await expect((await openView(page, 'Meal plan')).getByText(soup.title)).toBeVisible();
  await expect((await openView(page, 'Shopping list')).getByRole('checkbox', { name: /napkins/ })).toBeVisible();
  expect(await storedPlan(api)).toMatchObject([{ recipeId: soup.id, title: soup.title }]);
  expect((await storedList(api)).map((i) => i.item)).toEqual(['napkins']);

  // Everything, with a new recipe and link beside what the first two left.
  const bread = await createRecipe(api, 'E2E Rye Bread', [['500', 'g', 'rye flour']]);
  const breadLink = await shareThroughApi(api, bread.id);
  expect(await linkStatus(api, breadLink)).toBe(200);
  await page.reload();
  await openView(page, 'Recipes');
  await expect(recipeCardTitle(page, bread.title)).toBeVisible();
  await deleteMyData(page, 'account', ['Everything'], 'Delete everything');
  await expect(message(page, 'Deleted 1 recipe, your meal plan and your shopping list')).toBeVisible();
  expect(await listRecipes(api)).toEqual([]);
  expect(await storedPlan(api)).toEqual([]);
  expect(await storedList(api)).toEqual([]);
  expect(await linkStatus(api, breadLink)).toBe(404);
  await page.reload();
  await openView(page, 'Recipes');
  await expect(recipeCardTitle(page, bread.title)).toHaveCount(0);
  await expect((await openView(page, 'Meal plan')).getByText(soup.title)).toHaveCount(0);
  await expect((await openView(page, 'Shopping list')).getByText('napkins')).toHaveCount(0);
});
