// "Add from recipes" on the shopping list, end to end (see playwright.config.ts): several recipes
// chosen in one dialog, each for its own servings, and what is then on the list and stored. One of
// the recipes has markup in its title, which must only ever be shown as the text it is.
import type { Locator, Page } from '@playwright/test';
import { expect, signIn } from './fixtures';
import { createRecipe, storedList } from './kitchenApi';
import { test } from './kitchenFixtures';
import { message, openView } from './views';

const DIALOG = 'Add ingredients from recipes';
const HOSTILE_TITLE = 'E2E <img src=x onerror="window.pwned = 1"> & <b>Curry</b>';

async function press(control: Locator, times: number): Promise<void> {
  for (let i = 0; i < times; i++) await control.click();
}

async function box(control: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const found = await control.boundingBox();
  if (!found) throw new Error('The control is not on the screen.');
  return found;
}

/** The outline of the control that has focus, as the browser draws it. */
const focusOutline = (page: Page) =>
  page.evaluate(() => {
    const { outlineStyle, outlineWidth } = getComputedStyle(document.activeElement ?? document.body);
    return `${outlineWidth} ${outlineStyle}`;
  });

// A whole journey each, with the API reset first.
test.describe.configure({ timeout: 60_000 });

test('two recipes chosen on the shopping list are added for the servings set in the dialog', async ({ page, api }) => {
  // Each serves 2.
  const pilaf = await createRecipe(api, 'E2E Pilaf', [
    ['100', 'g', 'rice'],
    ['1/2', 'tsp', 'paprika'],
  ]);
  const curry = await createRecipe(api, HOSTILE_TITLE, [
    ['50', 'g', 'rice'],
    ['400', 'g', 'chickpeas'],
  ]);
  await signIn(page);
  let list = await openView(page, 'Shopping list');
  await expect(list.getByText('Type an item above, or choose Add from recipes.')).toBeVisible();

  const opener = list.getByRole('button', { name: 'Add from recipes', exact: true });
  const dialog = page.getByRole('dialog', { name: DIALOG });
  const search = dialog.getByLabel('Search your recipes');
  const summary = dialog.getByRole('status').last();
  const addToList = dialog.getByRole('button', { name: 'Add to list', exact: true });

  // With nothing chosen, a click outside closes it.
  await opener.click();
  await expect(search).toBeFocused();
  await expect(summary).toHaveText('No recipes chosen.');
  await expect(addToList).toBeDisabled();
  await page.mouse.click(8, 8);
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();

  await opener.click();
  await search.fill('E2E');
  await expect(dialog.getByRole('status').first()).toHaveText('2 recipes');
  // Enter in the search does nothing: there is no form to send.
  await search.press('Enter');
  await expect(dialog).toBeVisible();
  await expect(summary).toHaveText('No recipes chosen.');

  // A checkbox is named by the title alone; what stands beside it is its description.
  const pilafBox = dialog.getByRole('checkbox', { name: 'E2E Pilaf', exact: true });
  await expect(pilafBox).toHaveAccessibleDescription('Serves 2');
  await pilafBox.check();
  // The servings are now in the group beside it.
  await expect(pilafBox).toHaveAccessibleDescription('');
  const pilafServings = dialog.getByRole('group', { name: 'Servings for E2E Pilaf', exact: true });
  await press(pilafServings.getByRole('button', { name: 'Increase servings' }), 4);
  await expect(pilafServings).toContainText('6 servings');

  // A search that hides the first recipe does not take it out. The second is chosen with Space.
  await search.fill('E2E chickpeas');
  await expect(dialog.getByRole('checkbox')).toHaveCount(1);
  const curryBox = dialog.getByRole('checkbox', { name: HOSTILE_TITLE, exact: true });
  await expect(curryBox).toHaveAccessibleDescription('Serves 2');
  await curryBox.focus();
  await page.keyboard.press('Space');
  await expect(curryBox).toBeChecked();
  const curryServings = dialog.getByRole('group', { name: `Servings for ${HOSTILE_TITLE}`, exact: true });
  await curryServings.getByRole('button', { name: 'Decrease servings' }).click();
  await expect(curryServings).toContainText('1 serving');
  await expect(summary).toHaveText('2 recipes chosen, 4 ingredients.');

  // The title is text: no element was made of it, here or anywhere on the page.
  await expect(dialog.getByText(HOSTILE_TITLE, { exact: true })).toBeVisible();
  await expect(page.locator('img[src="x"], main b')).toHaveCount(0);

  // Escape empties the search first, and a click outside no longer closes: both are still chosen.
  await search.focus();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await expect(search).toHaveValue('');
  await page.mouse.click(8, 8);
  await expect(dialog).toBeVisible();
  await expect(summary).toHaveText('2 recipes chosen, 4 ingredients.');

  // Tab: the search, each recipe and then its servings, the two buttons, and round to Close.
  await search.fill('E2E');
  await expect(dialog.getByRole('checkbox')).toHaveCount(2);
  const inOrder = [
    dialog.getByRole('checkbox', { name: HOSTILE_TITLE, exact: true }),
    curryServings.getByRole('button', { name: 'Decrease servings' }),
    curryServings.getByRole('button', { name: 'Increase servings' }),
    dialog.getByRole('checkbox', { name: 'E2E Pilaf', exact: true }),
    pilafServings.getByRole('button', { name: 'Decrease servings' }),
    pilafServings.getByRole('button', { name: 'Increase servings' }),
    addToList,
    dialog.getByRole('button', { name: 'Cancel', exact: true }),
    dialog.getByRole('button', { name: 'Close', exact: true }),
    search,
  ];
  for (const control of inOrder) {
    await page.keyboard.press('Tab');
    await expect(control).toBeFocused();
    expect(await focusOutline(page)).toBe('3px solid');
  }

  await addToList.click();
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
  await expect(message(page, 'Added 4 ingredients from 2 recipes to your shopping list.')).toBeVisible();

  // Pilaf for 6 is three times its amounts, the curry for 1 is half of them; the rice is one line.
  await expect(list.getByRole('checkbox')).toHaveCount(3);
  for (const name of ['325 g rice', '200 g chickpeas', '1 1/2 tsp paprika']) {
    await expect(list.getByRole('checkbox', { name, exact: true })).toBeVisible();
  }
  await expect(list.getByText(HOSTILE_TITLE).first()).toBeVisible();
  await expect(page.locator('img[src="x"], main b')).toHaveCount(0);
  expect(await page.evaluate(() => 'pwned' in window)).toBe(false);

  // Stored in the order of the titles, A to Z, not in the order they were chosen in.
  await expect
    .poll(async () => (await storedList(api)).map(({ amount, unit, item, sources }) => ({ amount, unit, item, sources })))
    .toEqual([
      { amount: '325', unit: 'g', item: 'rice', sources: [curry.title, pilaf.title] },
      { amount: '200', unit: 'g', item: 'chickpeas', sources: [curry.title] },
      { amount: '1 1/2', unit: 'tsp', item: 'paprika', sources: [pilaf.title] },
    ]);

  await page.reload();
  list = await openView(page, 'Shopping list');
  await expect(list.getByRole('checkbox', { name: '325 g rice', exact: true })).toBeVisible();
  await expect(list.getByRole('checkbox')).toHaveCount(3);
});

test('the button and the dialog fit a wide screen and a phone, with every control large enough', async ({ page, api }) => {
  await createRecipe(api, 'E2E Pilaf with a title long enough to need a second line on a phone', [['100', 'g', 'rice']]);
  await signIn(page);
  const list = await openView(page, 'Shopping list');
  const opener = list.getByRole('button', { name: 'Add from recipes', exact: true });
  const addRow = list.locator('.shopping-add-row');
  const dialog = page.getByRole('dialog', { name: DIALOG });
  const panel = dialog.locator('.modal-panel');
  const row = dialog.getByRole('listitem').filter({ hasText: 'E2E Pilaf' });
  const servings = dialog.getByRole('group', { name: /^Servings for E2E Pilaf/ });
  const addToList = dialog.getByRole('button', { name: 'Add to list', exact: true });
  const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
  const summary = dialog.getByRole('status').last();

  // 1280 wide: the button is as wide as its words, at the left, 8px under the box.
  let [button, above] = [await box(opener), await box(addRow)];
  expect(button.x).toBeCloseTo(above.x, 0);
  expect(button.width).toBeLessThan(above.width / 2);
  expect(button.y - (above.y + above.height)).toBeCloseTo(8, 0);
  expect(button.height).toBeGreaterThanOrEqual(44);

  await opener.click();
  await dialog.getByLabel('Search your recipes').fill('E2E');
  await row.getByRole('checkbox').check();
  expect((await box(panel)).width).toBeCloseTo(520, 0);
  // The servings are beside the title, and what was chosen is beside the buttons.
  let [title, steps] = [await box(row.locator('label')), await box(servings)];
  expect(steps.x).toBeGreaterThanOrEqual(title.x + title.width - 1);
  expect((await box(summary)).x).toBeLessThan((await box(addToList)).x);
  expect((await box(summary)).y).toBeLessThan((await box(addToList)).y + (await box(addToList)).height);

  await page.setViewportSize({ width: 390, height: 844 });
  expect((await box(panel)).width).toBeCloseTo(370, 0);
  // The servings are on a line of their own under the title, and the buttons share a line under the summary.
  [title, steps] = [await box(row.locator('label')), await box(servings)];
  expect(steps.y).toBeGreaterThanOrEqual(title.y + title.height - 1);
  const [add, stop, said] = [await box(addToList), await box(cancel), await box(summary)];
  expect(add.y).toBeCloseTo(stop.y, 0);
  expect(add.width).toBeCloseTo(stop.width, 0);
  expect(said.y + said.height).toBeLessThanOrEqual(add.y + 1);
  // Nothing is wider than the panel: the title wraps instead of being cut off.
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(row.getByText(/second line on a phone$/)).toBeVisible();

  const targets = [
    dialog.getByRole('button', { name: 'Close', exact: true }),
    dialog.getByLabel('Search your recipes'),
    row.locator('label'),
    servings.getByRole('button', { name: 'Decrease servings' }),
    servings.getByRole('button', { name: 'Increase servings' }),
    addToList,
    cancel,
  ];
  for (const target of targets) {
    const { width, height } = await box(target);
    expect(Math.min(width, height), await target.evaluate((el) => el.outerHTML.slice(0, 80))).toBeGreaterThanOrEqual(44);
  }
  expect((await box(row)).height).toBeGreaterThanOrEqual(56);

  await cancel.click();
  await expect(dialog).toBeHidden();
  // On a phone the button is as wide as the box and its Add button together.
  [button, above] = [await box(opener), await box(addRow)];
  expect(button.width).toBeCloseTo(above.width, 0);
  expect(button.height).toBeGreaterThanOrEqual(44);
});
