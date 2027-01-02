// What is typed into the recipe form while a slow save runs, in a real browser against the real API: it stays
// in the form, and the next save puts it in the same recipe.
import type { Page } from '@playwright/test';
import { expect, listRecipes, recipeCardTitle, SAMPLE_TITLES, signIn, test } from './fixtures';
import { openRecipe } from './views';

const NOTE = "Your recipe is saved, but your newest changes aren't. Press Save Changes.";

/** The API stores what this method sends at once, but its answers wait until the returned function is called. */
async function holdAnswers(page: Page, method: 'POST' | 'PUT'): Promise<() => void> {
  let release = () => {};
  const mayAnswer = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/\/api\/recipes(\/[^/]+)?$/, async (route) => {
    if (route.request().method() !== method) return route.continue();
    const response = await route.fetch();
    await mayAnswer;
    await route.fulfill({ response });
  });
  return () => release();
}

for (const [name, size] of [
  ['wide', { width: 1280, height: 800 }],
  ['phone', { width: 375, height: 740 }],
] as const) {
  test(`text typed while a new recipe is saving is kept and goes to the same recipe (${name})`, async ({ page, api }) => {
    await page.setViewportSize(size);
    await signIn(page);
    await page.getByRole('button', { name: 'New Recipe' }).click();
    await page.getByRole('dialog', { name: 'Add New Recipe' }).getByLabel('Title *').fill('E2E Slow Stew');

    const answer = await holdAnswers(page, 'POST');
    await page.getByRole('button', { name: 'Create Recipe' }).click();
    await expect(page.getByRole('button', { name: 'Saving...' })).toBeVisible();
    const notes = page.locator('textarea[name="notes"]');
    await notes.click();
    await page.keyboard.type('Needs more ');
    answer();

    const form = page.getByRole('dialog', { name: 'Edit Recipe' });
    await expect(form.getByText(NOTE)).toBeInViewport();
    await expect(notes, 'the typing goes on where it was').toBeFocused();
    await page.keyboard.type('salt.');
    await expect(notes).toHaveValue('Needs more salt.');
    await expect(notes).toBeInViewport();

    await form.getByRole('button', { name: 'Save Changes' }).click();
    await expect(form).toBeHidden();
    await expect(recipeCardTitle(page, 'E2E Slow Stew')).toHaveCount(1);
    const stored = await listRecipes(api);
    expect(stored).toHaveLength(SAMPLE_TITLES.length + 1);
    expect(stored.find(({ title }) => title === 'E2E Slow Stew')).toMatchObject({ notes: 'Needs more salt.' });
  });
}

test('text typed while an edit is saving is kept, and the next save is no conflict', async ({ page, api }) => {
  const title = SAMPLE_TITLES[0];
  await signIn(page);
  const opened = await openRecipe(page, title);
  await opened.getByRole('button', { name: 'Edit Recipe', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Edit Recipe' });
  await form.getByLabel('Short Description').fill('First.');

  const answer = await holdAnswers(page, 'PUT');
  await form.getByRole('button', { name: 'Save Changes' }).click();
  await expect(form.getByRole('button', { name: 'Saving...' })).toBeVisible();
  await form.getByLabel('Short Description').fill('Second.');
  answer();
  await expect(form.getByText(NOTE)).toBeVisible();
  await form.getByRole('button', { name: 'Save Changes' }).click();
  await expect(form).toBeHidden();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  expect((await listRecipes(api)).find((one) => one.title === title)).toMatchObject({ description: 'Second.' });
});
