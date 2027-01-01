// A deleted recipe put back, with Undo and from Recently deleted, and deleted for good, through the real UI
// and the real API (see playwright.config.ts).
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { expect, listRecipes, recipeCardTitle, SAMPLE_TITLES, signIn } from './fixtures';
import { createRecipe, linkStatus, listItem, planEntry, saveList, savePlan } from './kitchenApi';
import { test, WEDNESDAY } from './kitchenFixtures';
import { look, photoOnCard } from './photoSteps';
import { message, openRecipe, openView } from './views';
import { DEAD_LINK } from './words';

// Each is a whole journey with several reloads, so it gets longer than the configured 30 seconds.
test.describe.configure({ timeout: 60_000 });

// The shared fixture deletes what the test before made, which puts it in Recently deleted.
test.beforeEach(async ({ api }) => {
  const emptied = await api.delete('/api/deleted-recipes', { headers: { 'X-Confirm-Delete-All': 'delete-chosen-data' } });
  expect(emptied.status(), await emptied.text()).toBe(204);
});

/** A picture of 400 x 200, red on its left half and blue on its right one, saved with the recipe. */
async function addPhoto(page: Page, api: APIRequestContext, id: string): Promise<void> {
  const base64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 400;
    canvas.height = 200;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser has no canvas.');
    context.fillStyle = '#f00';
    context.fillRect(0, 0, 200, 200);
    context.fillStyle = '#00f';
    context.fillRect(200, 0, 200, 200);
    return canvas.toDataURL('image/jpeg', 0.9).split(',')[1];
  });
  const saved = await api.put(`/api/recipes/${id}/photo`, {
    data: Buffer.from(base64, 'base64'),
    headers: { 'Content-Type': 'image/jpeg' },
  });
  expect(saved.status(), await saved.text()).toBe(200);
}
const PHOTO = { width: 400, height: 200, first: 'red', last: 'blue' };

async function share(api: APIRequestContext, id: string): Promise<string> {
  const made = await api.post(`/api/recipes/${id}/share`);
  expect(made.status(), await made.text()).toBe(200);
  return ((await made.json()) as { token: string }).token;
}

/** Deletes a recipe in its window, and returns once the bar with Undo is there. */
async function deleteRecipe(page: Page, title: string): Promise<Locator> {
  const opened = await openRecipe(page, title);
  await opened.getByRole('button', { name: 'Delete Recipe' }).click();
  await expect(opened.getByText('You can put it back for 30 days. Links you shared to it stop working.')).toBeVisible();
  await opened.getByRole('button', { name: 'Confirm Delete' }).click();
  await expect(opened).toBeHidden();
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  await expect(undo).toBeVisible();
  await expect(recipeCardTitle(page, title)).toBeHidden();
  return undo;
}

async function openRecentlyDeleted(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Recently deleted', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Recently deleted' });
  await expect(dialog).toBeVisible();
  return dialog;
}

const titles = async (api: APIRequestContext) => (await listRecipes(api)).map((recipe) => recipe.title);

test('Undo brings a deleted recipe back with its ID, so its meal plan entry opens it again', async ({ page, api }) => {
  const recipe = await createRecipe(api, 'E2E Undo Soup', [['1', 'cup', 'stock']]);
  await savePlan(api, [planEntry('e2e-1', WEDNESDAY, recipe, 2)]);
  await signIn(page);
  const undo = await deleteRecipe(page, recipe.title);
  expect(await titles(api)).not.toContain(recipe.title);

  // With the keyboard: it is the first stop from where the delete left the focus.
  await page.keyboard.press('Tab');
  await expect(undo).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(message(page, `“${recipe.title}” is back.`)).toBeVisible();
  await expect(undo).toBeHidden();
  await expect(recipeCardTitle(page, recipe.title)).toBeVisible();
  expect((await listRecipes(api)).filter(({ id }) => id === recipe.id)).toHaveLength(1);

  const plan = await openView(page, 'Meal plan');
  await plan.getByRole('button', { name: recipe.title, exact: true }).click();
  await expect(page.getByRole('dialog', { name: recipe.title }).getByText('stock')).toBeVisible();
});

test('after a reload a recipe is put back with its photo, and its old link stays dead', async ({ page, api, openLink }) => {
  const recipe = await createRecipe(api, 'E2E Photo Stew', [['2', 'cups', 'beans']]);
  await signIn(page);
  await addPhoto(page, api, recipe.id);
  const token = await share(api, recipe.id);
  await page.reload();
  expect(await look(photoOnCard(page, recipe.title))).toEqual(PHOTO);
  expect(await linkStatus(api, token)).toBe(200);

  await deleteRecipe(page, recipe.title);
  expect(await linkStatus(api, token)).toBe(404);
  await page.reload();
  const dialog = await openRecentlyDeleted(page);
  await dialog.getByRole('button', { name: `Restore ${recipe.title}` }).click();
  await expect(dialog.getByText(`“${recipe.title}” is back in your recipes.`)).toBeVisible();
  await expect(dialog.getByText('Nothing deleted in the last 30 days.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();

  expect(await look(photoOnCard(page, recipe.title))).toEqual(PHOTO);
  await page.reload();
  expect(await look(photoOnCard(page, recipe.title))).toEqual(PHOTO);
  await expect((await openLink(token)).page.getByText(DEAD_LINK)).toBeVisible();
});

test('a failed Undo is out of the way of an open window, comes back after it, and is not printed', async ({ page, api }) => {
  const recipe = await createRecipe(api, 'E2E Full Pantry', [['1', 'cup', 'rice']]);
  await saveList(api, [listItem('e2e-1', 'paper towels')]);
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page);
  const undo = await deleteRecipe(page, recipe.title);
  await page.route('**/api/deleted-recipes/*/restore', (route) =>
    route.fulfill({ status: 422, json: { error: 'Too many.', code: 'recipes' } })
  );
  await undo.click();
  const failure = page.getByText(`“${recipe.title}” is still deleted.`);
  await expect(failure).toBeVisible();

  const opened = await openRecipe(page, SAMPLE_TITLES[0]);
  await expect(failure).toBeHidden();
  await opened.getByRole('button', { name: 'Close' }).click();
  await expect(failure).toBeVisible();

  // The one view that is printed from the page itself, with the bar in it.
  const list = await openView(page, 'Shopping list');
  await expect(failure).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  await expect(list.getByText('paper towels')).toBeVisible();
  await expect(failure).toBeHidden();
});

test('a recipe deleted forever cannot be put back', async ({ page, api }) => {
  const recipe = await createRecipe(api, 'E2E Burnt Toast', [['1', 'slice', 'bread']]);
  await signIn(page);
  await deleteRecipe(page, recipe.title);
  const dialog = await openRecentlyDeleted(page);
  await dialog.getByRole('button', { name: `Delete ${recipe.title} forever` }).click();
  const question = dialog.getByRole('group', { name: `Delete “${recipe.title}” forever?` });
  await expect(question.getByText('This cannot be undone.')).toBeVisible();
  await question.getByRole('button', { name: 'Delete forever' }).click();
  await expect(dialog.getByText('Nothing deleted in the last 30 days.')).toBeVisible();

  const left = await api.get('/api/deleted-recipes');
  expect(((await left.json()) as { recipes: unknown[] }).recipes).toEqual([]);
  expect(await titles(api)).not.toContain(recipe.title);
});
