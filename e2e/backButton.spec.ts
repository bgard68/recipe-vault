// The browser's Back on a phone, end to end (see playwright.config.ts): it closes what is on top, one
// step at a time, and only then leaves the app. Every test comes from another page, as from another
// website, so that leaving the app one step too early or too late shows.
import type { Page } from '@playwright/test';
import { expect, listRecipes, SAMPLE_TITLES, signIn } from './fixtures';
import { planEntry, savePlan } from './kitchenApi';
import { test, WEDNESDAY } from './kitchenFixtures';
import { WEB_URL } from './support/servers';
import { openRecipe, openView } from './views';
import { WORDS } from './words';

const PAGE_BEFORE = `${WEB_URL}/privacy.html`;
const [TITLE] = SAMPLE_TITLES;
// The right form for a link, and nobody's.
const TOKEN = 'A'.repeat(43);

test.use({ viewport: { width: 375, height: 667 }, hasTouch: true });

const recipeList = (page: Page) => page.getByRole('region', { name: 'Recipes', exact: true });
const titleField = (page: Page) => page.getByRole('dialog').getByLabel('Title *');

async function startFromAnotherPage(page: Page): Promise<void> {
  await page.goto(PAGE_BEFORE);
  await signIn(page);
}

async function expectBackLeaves(page: Page): Promise<void> {
  await expect(page.locator('.modal-backdrop')).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(PAGE_BEFORE);
}

/** The app's own address, and in the history no more than a number. */
async function expectNothingPrivateInHistory(page: Page, address = `${WEB_URL}/`): Promise<void> {
  await expect(page).toHaveURL(address);
  const state = await page.evaluate(() => JSON.stringify(window.history.state));
  expect(state).toMatch(/^\{"backSteps":\d+\}$/);
}

test('Back closes the window on top, then the one below, then the view, and then leaves', async ({ page, api }) => {
  const recipe = (await listRecipes(api)).find((r) => r.title === TITLE);
  if (!recipe) throw new Error(`no recipe ${TITLE}`);
  await savePlan(api, [planEntry('e2e-1', WEDNESDAY, recipe, 2)]);
  await startFromAnotherPage(page);

  const plan = await openView(page, 'Meal plan');
  await plan.getByRole('button', { name: TITLE, exact: true }).click();
  const opened = page.getByRole('dialog', { name: TITLE });
  await expect(opened).toBeVisible();
  await opened.getByRole('button', { name: 'Plan this recipe' }).click();
  const planForm = page.getByRole('dialog', { name: WORDS.planDialog });
  await expect(planForm).toBeVisible();
  await expectNothingPrivateInHistory(page);

  await page.goBack();
  await expect(planForm).toBeHidden();
  await expect(opened).toBeVisible();
  await page.goBack();
  await expect(opened).toBeHidden();
  await expect(plan).toBeVisible();
  await page.goBack();
  await expect(recipeList(page)).toBeVisible();
  // From one view to the other is not a step: Back goes to the recipes from both.
  await openView(page, 'Meal plan');
  await openView(page, 'Shopping list');
  await page.goBack();
  await expect(recipeList(page)).toBeVisible();
  await expectBackLeaves(page);
});

test('Back asks before it closes a form with unsaved text, and no keeps the text', async ({ page }) => {
  const questions: string[] = [];
  let answer = false;
  page.on('dialog', (dialog) => {
    questions.push(dialog.message());
    void (answer ? dialog.accept() : dialog.dismiss());
  });
  await startFromAnotherPage(page);
  const form = page.getByRole('dialog', { name: 'Add New Recipe' });

  await page.getByRole('button', { name: 'New Recipe' }).click();
  await expect(form).toBeVisible();
  await page.goBack();
  await expect(form).toBeHidden();
  expect(questions, 'nothing was typed').toEqual([]);

  await page.getByRole('button', { name: 'New Recipe' }).click();
  const title = titleField(page);
  await title.fill('Half a recipe');
  for (const times of [1, 2]) {
    await page.goBack();
    await expect.poll(() => questions.length).toBe(times);
    await expect(title).toHaveValue('Half a recipe');
    // The form has its history entry back, so that the next Back asks again and does not leave.
    await expect.poll(() => page.evaluate(() => window.history.state as unknown)).toEqual({ backSteps: 1 });
  }
  expect(new Set(questions)).toEqual(new Set(['Discard your changes to this recipe?']));

  answer = true;
  await page.goBack();
  await expect(form).toBeHidden();
  expect(questions).toHaveLength(3);
  await expectBackLeaves(page);
});

test('a window closed by its button, Escape or a tap beside it leaves nothing for Back to do', async ({ page }) => {
  await startFromAnotherPage(page);
  const close = [
    async () => page.getByRole('button', { name: 'Close', exact: true }).click(),
    async () => page.keyboard.press('Escape'),
    async () => page.locator('.modal-backdrop').click({ position: { x: 2, y: 2 } }),
  ];
  for (const closeIt of close) {
    const opened = await openRecipe(page, TITLE);
    await closeIt();
    await expect(opened).toBeHidden();
  }
  // Edit puts the form in the place of the recipe's window: one step, not two.
  const opened = await openRecipe(page, TITLE);
  await opened.getByRole('button', { name: 'Edit Recipe' }).click();
  await expect(page.getByRole('dialog', { name: 'Edit Recipe' })).toBeVisible();
  await page.goBack();
  await openView(page, 'Shopping list');
  await openView(page, 'Recipes');
  await expect.poll(() => page.evaluate(() => window.history.state as unknown)).toEqual({ backSteps: 0 });
  await expectBackLeaves(page);
});

test('Back closes the phone menu, and leaves a window open that is deleting', async ({ page }) => {
  await startFromAnotherPage(page);
  const opened = await openRecipe(page, TITLE);
  await opened.getByRole('button', { name: 'More actions' }).click();
  await expect(page.getByRole('menu')).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(opened).toBeVisible();

  let answerDelete = () => {};
  const mayAnswer = new Promise<void>((resolve) => {
    answerDelete = resolve;
  });
  await page.route('**/api/recipes/*', async (route) => {
    if (route.request().method() === 'DELETE') await mayAnswer;
    await route.continue();
  });
  await opened.getByRole('button', { name: 'Delete Recipe' }).click();
  await opened.getByRole('button', { name: 'Confirm Delete' }).click();
  await expect(opened.getByRole('button', { name: 'Deleting...' })).toBeVisible();
  await page.goBack();
  await expect.poll(() => page.evaluate(() => window.history.state as unknown)).toEqual({ backSteps: 1 });
  await expect(opened).toBeVisible();
  answerDelete();
  await expect(opened).toBeHidden();
  await expectBackLeaves(page);
});

test('a reload, Forward and quick repeated Backs leave the app and its history in step', async ({ page }) => {
  await startFromAnotherPage(page);
  const opened = await openRecipe(page, TITLE);
  await page.reload();
  // The preview sign-in outlives a reload, and the window does not.
  await expect(recipeList(page)).toBeVisible();
  await expect(opened).toBeHidden();

  await openRecipe(page, TITLE);
  await page.goBack();
  await expect(recipeList(page), 'Back stays in the app').toBeVisible();
  await expect(opened).toBeHidden();
  await page.goForward();
  await expect.poll(() => page.evaluate(() => window.history.state as unknown)).toEqual({ backSteps: 0 });
  await expect(opened).toBeHidden();

  await openView(page, 'Shopping list');
  await openView(page, 'Recipes');
  await openRecipe(page, TITLE);
  await opened.getByRole('button', { name: 'Plan this recipe' }).click();
  await expect(page.getByRole('dialog', { name: WORDS.planDialog })).toBeVisible();
  await page.evaluate(() => {
    window.history.back();
    window.history.back();
  });
  await expect(page.locator('.modal-backdrop')).toHaveCount(0);
  await expect(recipeList(page)).toBeVisible();
  await expectBackLeaves(page);
});

test('a shared link pasted over an open form keeps the form, and Back closes only the question', async ({ page }) => {
  await startFromAnotherPage(page);
  await page.getByRole('button', { name: 'New Recipe' }).click();
  await titleField(page).fill('Half a recipe');

  await page.goto(`${WEB_URL}/#share=${TOKEN}`);
  const question = page.getByRole('dialog', { name: 'Open the shared recipe?' });
  await expect(question).toBeVisible();
  await expect(titleField(page)).toHaveValue('Half a recipe');
  await expect(page).toHaveURL(`${WEB_URL}/`);
  await page.goBack();
  await expect(question).toBeHidden();
  await expect(titleField(page)).toHaveValue('Half a recipe');
  await expectNothingPrivateInHistory(page);
});

test('leaving the demo with a window open does not bring the demo back into the address', async ({ page, microsoftSite }) => {
  await page.goto(`${microsoftSite}/privacy.html`);
  await page.goto(`${microsoftSite}/?demo`);
  await expect(page.getByText('Demo: saved only in this browser')).toBeVisible();
  await openView(page, 'Meal plan');
  const account = page.getByRole('dialog', { name: 'You Are Using the Demo' });
  const openAccount = async () => {
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Account', exact: true }).click();
    await expect(account).toBeVisible();
  };
  await openAccount();
  await page.goBack();
  await expect(page.getByRole('main', { name: 'Meal plan' }), 'Back stays in the demo').toBeVisible();
  await expect(account).toBeHidden();
  await openAccount();
  await expectNothingPrivateInHistory(page, `${microsoftSite}/?demo`);
  await account.getByRole('button', { name: 'Leave Demo and Sign In' }).click();

  await expect(page.getByRole('button', { name: 'Try the demo' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.history.state as unknown)).toEqual({ backSteps: 0 });
  await expect(page).toHaveURL(`${microsoftSite}/`);
  await page.goBack();
  await expect(page).toHaveURL(`${microsoftSite}/privacy.html`);
});
