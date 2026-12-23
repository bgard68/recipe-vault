// The meal plan and the shopping list, on an account and in the demo, end to end (see
// playwright.config.ts). Written from the agreed rules, not from the components, so a failure here
// means the app and the agreement differ, or that a name in words.ts is not the one on screen.
import type { Locator, Page } from '@playwright/test';
import { expect, listRecipes, recipeCardTitle, SAMPLE_TITLES, signIn } from './fixtures';
import { createRecipe, planEntry, savePlan, storedList, storedPlan } from './kitchenApi';
import { test, WEDNESDAY } from './kitchenFixtures';
import { apiPaths, FONT_HOSTS, otherHosts, watch } from './traffic';
import { deleteMyData, message, openRecipe, openView } from './views';
import { WORDS } from './words';

// In the same week as WEDNESDAY, and in the week after it.
const THURSDAY = '2027-03-11';
const FRIDAY = '2027-03-12';
const NEXT_WEDNESDAY = '2027-03-17';

async function increaseServings(recipe: Locator, times: number): Promise<void> {
  const more = recipe.getByRole('button', { name: 'Increase servings' });
  for (let i = 0; i < times; i++) await more.click();
}

/** Fills in the plan form in the open dialog and saves it. */
async function submitPlan(page: Page, date: string, servings?: number): Promise<void> {
  const form = page.getByRole('dialog', { name: WORDS.planDialog });
  await form.getByLabel(WORDS.dayField).fill(date);
  if (servings !== undefined) await form.getByLabel(WORDS.servingsField).fill(String(servings));
  await form.getByRole('button', { name: WORDS.savePlan }).click();
  await expect(form).toBeHidden();
}

/**
 * The weekday a planned recipe is shown under: that of the smallest part of the page that holds
 * both the title and the name of a day, so it does not depend on how the week is marked up.
 */
async function shownDays(main: Locator, title: string): Promise<string[]> {
  return main.getByText(title).first().evaluate((start) => {
    for (let part: HTMLElement | null = start as HTMLElement; part; part = part.parentElement) {
      const names = part.innerText.match(/\b(sun|mon|tue|wed|thu|fri|sat)(?=(day|sday|nesday|rsday|urday)?\b)/gi);
      if (names) return [...new Set(names.map((name) => name.toLowerCase()))];
    }
    return [];
  });
}

/** An amount and its item as one line of the list: "350 g rice", but not "1350 g rice". */
const line = (amount: string, unit: string, item: string) =>
  new RegExp(`(?<![\\d./])${amount}\\s*${unit}\\s*${item}`);

async function expectLine(main: Locator, expected: RegExp): Promise<void> {
  await expect(main).toContainText(expected, { useInnerText: true });
}

// Each is a whole journey with several reloads, so it gets longer than the configured 30 seconds.
test.describe.configure({ timeout: 60_000 });

test('a recipe planned from its window is in the week, can be changed, and can be removed', async ({ page, api }) => {
  const recipe = await createRecipe(api, 'E2E Barley Broth', [['100', 'g', 'barley']]);
  await signIn(page);

  const opened = await openRecipe(page, recipe.title);
  await increaseServings(opened, 4);
  await opened.getByRole('button', { name: 'Plan this recipe' }).click();
  // The servings chosen in the window are carried over, not typed again.
  await submitPlan(page, WEDNESDAY);
  await expect(message(page, 'Planned for Wednesday, March 10, for 6 servings.')).toBeVisible();
  await expect
    .poll(() => storedPlan(api))
    .toMatchObject([{ date: WEDNESDAY, recipeId: recipe.id, title: recipe.title, servings: 6 }]);
  await page.keyboard.press('Escape');
  await expect(opened).toBeHidden();

  let plan = await openView(page, 'Meal plan');
  await expect(plan.getByText(recipe.title)).toBeVisible();
  expect(await shownDays(plan, recipe.title)).toEqual(['wed']);

  await page.reload();
  plan = await openView(page, 'Meal plan');
  await expect(plan.getByText(recipe.title)).toBeVisible();
  expect(await shownDays(plan, recipe.title)).toEqual(['wed']);

  const [{ id }] = await storedPlan(api);
  await plan.getByRole('button', { name: WORDS.changeEntry }).click();
  await submitPlan(page, FRIDAY, 3);
  // The same entry, changed: not a second one beside it.
  await expect.poll(() => storedPlan(api)).toMatchObject([{ id, date: FRIDAY, servings: 3 }]);
  expect(await storedPlan(api)).toHaveLength(1);

  await page.reload();
  plan = await openView(page, 'Meal plan');
  await expect(plan.getByText(recipe.title)).toBeVisible();
  expect(await shownDays(plan, recipe.title)).toEqual(['fri']);
  await expect(plan.getByText(/\b3 servings\b/i)).toBeVisible();

  await plan.getByRole('button', { name: WORDS.removeEntry }).click();
  // In the days only: the message above them names the recipe that was removed.
  await expect(plan.getByRole('listitem').getByText(recipe.title)).toHaveCount(0);
  await expect.poll(() => storedPlan(api)).toEqual([]);
  await page.reload();
  plan = await openView(page, 'Meal plan');
  await expect(plan.getByText(recipe.title)).toHaveCount(0);
  // Only the plan changed: the recipe itself is still there.
  expect((await listRecipes(api)).some((r) => r.id === recipe.id)).toBe(true);
});

test('ingredients are added for the chosen servings, merged, ticked off and cleared', async ({ page, api }) => {
  const pilaf = await createRecipe(api, 'E2E Pilaf', [
    ['100', 'g', 'rice'],
    ['1/2', 'tsp', 'paprika'],
  ]);
  const curry = await createRecipe(api, 'E2E Curry', [
    ['50', 'g', 'rice'],
    ['400', 'g', 'chickpeas'],
  ]);
  await signIn(page);

  const first = await openRecipe(page, pilaf.title);
  await increaseServings(first, 4);
  await first.getByRole('button', { name: 'Add to shopping list' }).click();
  await expect(message(page, 'Added 2 ingredients for 6 servings to your shopping list.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(first).toBeHidden();

  let list = await openView(page, 'Shopping list');
  await expectLine(list, line('300', 'g', 'rice'));
  await expectLine(list, line('1 1/2', 'tsp', 'paprika'));

  await openView(page, 'Recipes');
  const second = await openRecipe(page, curry.title);
  await second.getByRole('button', { name: 'Add to shopping list' }).click();
  // A merged ingredient counts as added.
  await expect(message(page, 'Added 2 ingredients for 2 servings to your shopping list.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(second).toBeHidden();

  // The rice of both recipes is one row on screen. Stored, each recipe's stays a line of its own.
  list = await openView(page, 'Shopping list');
  await expect(list.getByRole('checkbox', { name: /rice/ })).toHaveCount(1);
  await expectLine(list, line('350', 'g', 'rice'));
  await expectLine(list, line('400', 'g', 'chickpeas'));
  await expect.poll(async () => (await storedList(api)).length).toBe(4);
  const rice = (await storedList(api))
    .filter((i) => i.item === 'rice')
    .map(({ amount, unit, checked, sources }) => ({ amount, unit, checked, sources }));
  expect(rice).toHaveLength(2);
  expect(rice).toContainEqual({ amount: '300', unit: 'g', checked: false, sources: [pilaf.title] });
  expect(rice).toContainEqual({ amount: '50', unit: 'g', checked: false, sources: [curry.title] });

  await list.getByRole('checkbox', { name: /paprika/ }).check();
  await list.getByRole('checkbox', { name: /chickpeas/ }).check();
  await expect
    .poll(async () => (await storedList(api)).filter((i) => i.checked).map((i) => i.item).sort())
    .toEqual(['chickpeas', 'paprika']);

  await page.reload();
  list = await openView(page, 'Shopping list');
  await expect(list.getByRole('checkbox', { name: /paprika/ })).toBeChecked();
  await expect(list.getByRole('checkbox', { name: /chickpeas/ })).toBeChecked();
  await expect(list.getByRole('checkbox', { name: /rice/ })).not.toBeChecked();

  await list.getByRole('button', { name: WORDS.clearTicked }).click();
  await expect(list.getByRole('checkbox')).toHaveCount(1);
  await expect.poll(async () => (await storedList(api)).map((i) => i.item)).toEqual(['rice', 'rice']);
  await page.reload();
  list = await openView(page, 'Shopping list');
  await expect(list.getByRole('checkbox', { name: /rice/ })).not.toBeChecked();
  await expect(list.getByRole('checkbox')).toHaveCount(1);
});

test('a planned week goes on the shopping list, for the planned servings and that week only', async ({ page, api }) => {
  const pilaf = await createRecipe(api, 'E2E Pilaf', [
    ['100', 'g', 'rice'],
    ['10', 'g', 'butter'],
  ]);
  const curry = await createRecipe(api, 'E2E Curry', [
    ['50', 'g', 'rice'],
    ['400', 'g', 'chickpeas'],
  ]);
  const later = await createRecipe(api, 'E2E Later Stew', [['700', 'g', 'turnips']]);
  await savePlan(api, [
    planEntry('e2e-1', WEDNESDAY, pilaf, 6),
    planEntry('e2e-2', THURSDAY, curry, 2),
    planEntry('e2e-3', NEXT_WEDNESDAY, later, 2),
  ]);
  await signIn(page);

  const plan = await openView(page, 'Meal plan');
  await expect(plan.getByText(pilaf.title)).toBeVisible();
  await expect(plan.getByText(curry.title)).toBeVisible();
  await expect(plan.getByText(later.title)).toHaveCount(0);
  await plan.getByRole('button', { name: WORDS.addWeekToList }).click();
  const choose = page.getByRole('dialog', { name: /shopping list/i });
  await choose.getByRole('button', { name: WORDS.confirmAddWeek }).click();
  await expect(message(page, 'Added 4 ingredients from 2 recipes to your shopping list.')).toBeVisible();

  const list = await openView(page, 'Shopping list');
  await expectLine(list, line('350', 'g', 'rice'));
  await expectLine(list, line('30', 'g', 'butter'));
  await expectLine(list, line('400', 'g', 'chickpeas'));
  await expect(list).not.toContainText('turnips');
  await expect
    .poll(async () => (await storedList(api)).map((i) => `${i.amount} ${i.unit} ${i.item}`).sort())
    .toEqual(['30 g butter', '350 g rice', '400 g chickpeas']);
});

test('the demo has the planner and the list, keeps them, offers no sharing and calls no API', async ({ page, microsoftSite }) => {
  const title = SAMPLE_TITLES[0]; // Four servings, with 2 tbsp olive oil.
  const seen = watch(page.context());
  await page.goto(`${microsoftSite}/?demo`);
  await expect(page.getByText('Demo: saved only in this browser')).toBeVisible();

  const opened = await openRecipe(page, title);
  await increaseServings(opened, 2);
  await opened.getByRole('button', { name: 'Add to shopping list' }).click();
  await expect(message(page, 'Added 9 ingredients for 6 servings to your shopping list.')).toBeVisible();
  await opened.getByRole('button', { name: 'Plan this recipe' }).click();
  await submitPlan(page, WEDNESDAY);
  await expect(message(page, 'Planned for Wednesday, March 10, for 6 servings.')).toBeVisible();

  // No sharing, in the header's buttons or in the phone's menu.
  await expect(opened.getByRole('button', { name: 'Print', exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: /share/i })).toHaveCount(0);
  await page.setViewportSize({ width: 375, height: 800 });
  await opened.getByRole('button', { name: 'More actions' }).click();
  await expect(page.getByRole('menuitem', { name: 'Print recipe' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /share/i })).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 720 });
  // The wider window closes the menu, which then leaves its history entry; only the recipe's is left.
  // A reload in the same millisecond is lost, as the browser then does only one of the two.
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.history.state as unknown)).toEqual({ backSteps: 1 });

  await page.reload();
  const plan = await openView(page, 'Meal plan');
  await expect(plan.getByText(title)).toBeVisible();
  expect(await shownDays(plan, title)).toEqual(['wed']);
  let list = await openView(page, 'Shopping list');
  await expectLine(list, line('3', 'tbsp', 'olive oil'));
  await list.getByRole('checkbox', { name: /olive oil/ }).check();
  await page.reload();
  list = await openView(page, 'Shopping list');
  await expect(list.getByRole('checkbox', { name: /olive oil/ })).toBeChecked();

  // Deleting only the list works in the demo too, and stays in this browser.
  await deleteMyData(page, 'demo', ['Shopping list'], 'Delete shopping list');
  await page.reload();
  list = await openView(page, 'Shopping list');
  await expect(list.getByText('olive oil')).toHaveCount(0);
  await expect((await openView(page, 'Meal plan')).getByText(title)).toBeVisible();
  await openView(page, 'Recipes');
  await expect(recipeCardTitle(page, title)).toBeVisible();

  expect(apiPaths(seen.requests)).toEqual([]);
  expect(otherHosts(seen.requests, microsoftSite).filter((host) => !FONT_HOSTS.includes(host))).toEqual([]);
});
