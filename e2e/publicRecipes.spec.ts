// A recipe that the site's owner makes public, end to end: in the owner's window, in the demo of a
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

/** Presses a button of the window and waits for what the API says to it. */
async function press(page: Page, dialog: Locator, button: string, method: 'PUT' | 'DELETE') {
  const answer = page.waitForResponse(
    (res) => res.request().method() === method && /^\/api\/recipes\/[^/]+\/publication$/.test(new URL(res.url()).pathname)
  );
  await dialog.getByRole('button', { name: button, exact: true }).click();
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

/** Opens the window with the choices from the recipe's own window. */
async function openChoices(page: Page, title: string, windowName: string): Promise<Locator> {
  const opened = await openRecipe(page, title);
  await opened.getByRole('button', { name: 'Make public', exact: true }).click();
  return page.getByRole('dialog', { name: windowName });
}

async function publicListText(api: APIRequestContext): Promise<string> {
  const list = await api.get('/api/public/recipes');
  expect(list.status()).toBe(200);
  return await list.text();
}

// Both tests use the "Make recipe public" window, which is gone. Set aside by the owner on 2027-01-01 until the
// move to PostgreSQL is done. ownersDemo.spec.ts has the same two journeys on the screens there are now.
test.skip('a public recipe is in the demo without its notes and photo, until its owner removes it', async ({
  page,
  api,
  browser,
  microsoftSite,
}) => {
  const recipe = await signInWithRecipe(page, api, 'E2E Public Chowder', PRIVATE_NOTE);

  // The owner makes it public as the window offers it: in the demo, without the photo and the notes.
  let choices = await openChoices(page, recipe.title, 'Make recipe public');
  await expect(choices.getByText('Anyone will be able to see this recipe, without signing in.')).toBeVisible();
  await expect(choices.getByRole('checkbox', { name: 'Show it in the demo' })).toBeChecked();
  for (const name of ['Give it to new accounts', 'Include my photo', 'Include my notes']) {
    await expect(choices.getByRole('checkbox', { name })).not.toBeChecked();
  }
  const published = await press(page, choices, 'Make public', 'PUT');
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
    choices = await openChoices(page, recipe.title, 'Public recipe options');
    await expect(choices.getByRole('button', { name: 'Update', exact: true })).toBeVisible();
    await choices.getByRole('button', { name: 'Remove', exact: true }).click();
    const question = choices.getByRole('group', { name: `Remove "${recipe.title}"? Your own recipe stays.` });
    await expect(question).toBeFocused();
    expect((await press(page, question, 'Remove', 'DELETE')).status()).toBe(204);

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

test.skip('"Update the demo" brings a new title to a visitor, who keeps the photo, the notes and the favorite mark', async ({
  page,
  api,
  browser,
  microsoftSite,
}) => {
  const recipe = await signInWithRecipe(page, api, 'E2E Public Stew', PUBLIC_NOTE);
  const newTitle = 'E2E Public Winter Stew';

  const choices = await openChoices(page, recipe.title, 'Make recipe public');
  await choices.getByRole('checkbox', { name: 'Include my photo' }).check();
  await choices.getByRole('checkbox', { name: 'Include my notes' }).check();
  const published = await press(page, choices, 'Make public', 'PUT');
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

    // The owner changes the title. That alone changes nothing in the demo.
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
    const waiting = manage.getByRole('region', { name: 'You changed 1 recipe', exact: true });
    // The new title is only in the owner's own recipe: what is public still has the old one.
    await expect(waiting.getByRole('listitem').filter({ hasText: recipe.title })).toBeVisible();
    expect((await press(page, waiting, 'Update the demo', 'PUT')).status()).toBe(200);
    const updated = manage.getByRole('region', { name: 'The demo is updated', exact: true });
    await expect(updated.getByText(`It now shows your new ${newTitle}.`)).toBeVisible();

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
