// A recipe that the site's owner puts in the demo, end to end: in the owner's window, in the demo of a
// visitor without an account, updated there, and gone again (see playwright.config.ts).
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { expect, recipeCardTitle, recipeList, SAMPLE_TITLES, signIn } from './fixtures';
import { createRecipe } from './kitchenApi';
import { test } from './kitchenFixtures';
import { demoApiCalls, watch } from './traffic';
import { openRecipe } from './views';

// The API lets one account publish. e2e/start-api.mjs must start it with Publishing__OwnerUserId set
// to the local dev user; without it this test fails.

const PRIVATE_NOTE = 'E2E-PRIVATE-NOTE do not show this';

// A whole journey of two people with several page loads, so it gets longer than the configured 30 seconds.
test.describe.configure({ timeout: 60_000 });

const smallJpeg = (page: Page) =>
  page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 40;
    canvas.height = 40;
    if (!canvas.getContext('2d')) throw new Error('This browser has no canvas.');
    return canvas.toDataURL('image/jpeg').split(',')[1];
  });

/** Presses a button of `where` and waits for what the API says to it. */
async function press(page: Page, where: Locator, button: string, method: 'PUT' | 'DELETE') {
  const answer = page.waitForResponse(
    (res) => res.request().method() === method && /^\/api\/recipes\/[^/]+\/publication$/.test(new URL(res.url()).pathname)
  );
  await where.getByRole('button', { name: button, exact: true }).click();
  return await answer;
}

/** Signs the owner in with a recipe of their own that has notes and a photo. */
async function signInWithRecipe(page: Page, api: APIRequestContext, title: string, notes: string) {
  const recipe = await createRecipe(api, title, [['400', 'g', 'sweetcorn']], { notes });
  await signIn(page);
  const saved = await api.put(`/api/recipes/${recipe.id}/photo`, {
    data: Buffer.from(await smallJpeg(page), 'base64'),
    headers: { 'Content-Type': 'image/jpeg' },
  });
  expect(saved.status(), await saved.text()).toBe(200);
  await page.reload();
  return recipe;
}

/** Opens the question about notes and photo from the recipe's own window. */
async function openQuestion(page: Page, title: string): Promise<Locator> {
  const opened = await openRecipe(page, title);
  // At once: the first window of a new account also links its samples to the app's recipes, and a press in
  // those few milliseconds has to wait for that instead of being refused.
  await opened.getByRole('button', { name: 'Put in the demo', exact: true }).click();
  return page.getByRole('dialog', { name: `Put “${title}” in the demo?` });
}

async function publicListText(api: APIRequestContext): Promise<string> {
  const list = await api.get('/api/public/recipes');
  expect(list.status()).toBe(200);
  return await list.text();
}

test('a recipe is in the demo without its notes and photo, until its owner takes it out', async ({
  page,
  api,
  browser,
  microsoftSite,
}) => {
  const recipe = await signInWithRecipe(page, api, 'E2E Public Chowder', PRIVATE_NOTE);

  // The owner puts it in as the question offers it: without the photo and the notes.
  const choices = await openQuestion(page, recipe.title);
  await expect(choices.getByText('Anyone can see it, without signing in.')).toBeVisible();
  for (const name of ['Show my photo', 'Show my notes']) {
    await expect(choices.getByRole('checkbox', { name })).not.toBeChecked();
  }
  const published = await press(page, choices, 'Put in the demo', 'PUT');
  expect(published.status()).toBe(200);
  expect(await published.json()).toMatchObject({ inDemo: true, forNewAccounts: false, includesNotes: false, photo: null });

  // The public answer says nothing about the owner, nor what was not ticked.
  const text = await publicListText(api);
  expect(text).toContain(recipe.title);
  for (const secret of ['E2E-PRIVATE-NOTE', 'local-dev-user', recipe.id, '"photo"']) expect(text).not.toContain(secret);

  const context = await browser.newContext();
  try {
    const seen = watch(context);
    const visitor = await context.newPage();
    await visitor.goto(`${microsoftSite}/?demo`);
    const shown = await openRecipe(visitor, recipe.title);
    await expect(shown.getByText('sweetcorn')).toBeVisible();
    await expect(shown.getByText('Cook it gently.')).toBeVisible();
    await expect(visitor.locator('body')).not.toContainText('E2E-PRIVATE-NOTE');

    // The owner takes it back, from the recipe's window as it is after a reload.
    await page.reload();
    const opened = await openRecipe(page, recipe.title);
    expect((await press(page, opened, 'Take out of the demo', 'DELETE')).status()).toBe(204);
    await expect(opened.getByRole('button', { name: 'Put in the demo', exact: true })).toBeEnabled();

    await visitor.reload();
    await expect(recipeCardTitle(visitor, SAMPLE_TITLES[0])).toBeVisible();
    await expect(recipeCardTitle(visitor, recipe.title)).toHaveCount(0);
    expect(await demoApiCalls(seen.requests, microsoftSite), 'the demo sends nothing of the visitor').toEqual([]);
  } finally {
    await context.close();
  }

  // It is still the owner's own recipe.
  await page.reload();
  await expect(recipeCardTitle(page, recipe.title)).toBeVisible();
});

const PUBLIC_NOTE = 'E2E-PUBLIC-NOTE better the next day';

/** The visitor's copy has the public photo, really loaded, and the notes. Leaves its window open. */
async function expectPhotoAndNotes(visitor: Page, title: string): Promise<Locator> {
  const shown = await openRecipe(visitor, title);
  await expect(shown.getByText(PUBLIC_NOTE)).toBeVisible();
  const photo = shown.getByRole('img', { name: title });
  await expect(photo).toHaveAttribute('src', /\/api\/public\/photos\/[0-9a-f]{16}$/);
  await expect.poll(() => photo.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  return shown;
}

test('"Update all" brings a new title to a visitor, who keeps the photo, the notes and the favorite mark', async ({
  page,
  api,
  browser,
  microsoftSite,
}) => {
  const recipe = await signInWithRecipe(page, api, 'E2E Public Stew', PUBLIC_NOTE);
  const newTitle = 'E2E Public Winter Stew';

  const choices = await openQuestion(page, recipe.title);
  await choices.getByRole('checkbox', { name: 'Show my photo' }).check();
  await choices.getByRole('checkbox', { name: 'Show my notes' }).check();
  const published = await press(page, choices, 'Put in the demo', 'PUT');
  expect(published.status()).toBe(200);
  expect(await published.json()).toMatchObject({ inDemo: true, includesNotes: true, photo: expect.any(String) });

  const context = await browser.newContext();
  try {
    const seen = watch(context);
    const visitor = await context.newPage();
    await visitor.goto(`${microsoftSite}/?demo`);
    const shown = await expectPhotoAndNotes(visitor, recipe.title);
    const favorite = shown.getByRole('button', { name: 'Toggle favorite' });
    await expect(favorite).toHaveAttribute('aria-pressed', 'false');
    await favorite.click();
    await expect(favorite).toHaveAttribute('aria-pressed', 'true');

    // The owner changes the title. Save Changes alone changes nothing in the demo.
    await page.reload();
    const own = await openRecipe(page, recipe.title);
    await own.getByRole('button', { name: 'Edit Recipe', exact: true }).click();
    const form = page.getByRole('dialog', { name: 'Edit Recipe' });
    await form.getByLabel('Title *').fill(newTitle);
    await form.getByRole('button', { name: 'Save Changes' }).click();
    // The saved recipe opens again.
    await page.getByRole('dialog', { name: newTitle }).getByRole('button', { name: 'Close', exact: true }).click();
    await expect(form).toBeHidden();
    expect(await publicListText(api)).not.toContain(newTitle);

    await page.getByRole('button', { name: 'Manage demo', exact: true }).click();
    const manage = page.getByRole('main', { name: 'Manage demo' });
    await expect(manage.getByText('You edited 1 recipe.')).toBeVisible();
    await expect(manage.getByText('The demo shows the old version.')).toBeVisible();
    await manage.getByRole('searchbox', { name: 'Search all recipes' }).fill(newTitle);
    const row = manage.getByRole('listitem').filter({ hasText: newTitle });
    await expect(row.getByText('Edited. Demo shows the old version')).toBeVisible();
    expect((await press(page, manage, 'Update all', 'PUT')).status()).toBe(200);
    await expect(row.getByText('In the demo', { exact: true })).toBeVisible();
    await expect(manage.getByRole('button', { name: 'Update all' })).toHaveCount(0);

    await visitor.reload();
    await expect(recipeCardTitle(visitor, newTitle)).toBeVisible();
    await expect(recipeCardTitle(visitor, recipe.title)).toHaveCount(0);
    const card = recipeList(visitor)
      .getByRole('article')
      .filter({ has: visitor.getByRole('button', { name: newTitle, exact: true }) });
    await expect(card.getByRole('button', { name: 'Remove from favorites' })).toHaveAttribute('aria-pressed', 'true');
    await expectPhotoAndNotes(visitor, newTitle);
    expect(await demoApiCalls(seen.requests, microsoftSite), 'the demo sends nothing of the visitor').toEqual([]);
  } finally {
    await context.close();
  }

  // Nothing public is left for the next test. After a failure the `api` fixture deletes the recipe instead.
  const deleted = await api.delete(`/api/recipes/${recipe.id}`);
  expect(deleted.status(), await deleted.text()).toBe(200);
  expect(await publicListText(api)).not.toContain(newTitle);
});
