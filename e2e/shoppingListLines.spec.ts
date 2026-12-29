// The shopping list's lines in a real browser, where the layout decides which buttons can be used.
import { expect } from './fixtures';
import { test } from './kitchenFixtures';
import { openView } from './views';

test('items are crossed out in place, moved and deleted, on a computer and on a phone', async ({ page, microsoftSite }) => {
  await page.goto(`${microsoftSite}/?demo`);
  const list = await openView(page, 'Shopping list');
  for (const item of ['milk', '2 lb beef', 'salt']) {
    await list.getByLabel('Add an item').fill(item);
    await list.getByLabel('Add an item').press('Enter');
  }
  const names = list.locator('.shopping-name');
  await expect(names).toHaveText(['milk', '2 lb beef', 'salt']);

  await list.getByRole('checkbox', { name: '2 lb beef' }).check();
  await expect(names).toHaveText(['milk', '2 lb beef', 'salt']);
  await expect(names.nth(1)).toHaveCSS('text-decoration-line', 'line-through');
  await expect(names.nth(0)).toHaveCSS('text-decoration-line', 'none');

  // On a computer every action is a button.
  await expect(list.getByRole('button', { name: 'More actions for salt' })).toBeHidden();
  const up = list.getByRole('button', { name: 'Move salt up' });
  await up.focus();
  await page.keyboard.press('Enter');
  await expect(names).toHaveText(['milk', 'salt', '2 lb beef']);
  await expect(up).toBeFocused();

  // On a phone the arrows come with a tap on the grip, Edit and Delete are in the line's menu, and
  // nothing is wider than the screen.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(list.getByRole('button', { name: 'Edit salt' })).toBeHidden();
  await list.getByRole('button', { name: 'Reorder salt' }).click();
  await list.getByRole('button', { name: 'Move salt up' }).click();
  await expect(names).toHaveText(['salt', 'milk', '2 lb beef']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const menu = list.getByRole('button', { name: 'More actions for milk' });
  await menu.click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  await list.getByRole('button', { name: 'Cancel' }).click();
  await expect(menu).toBeFocused();
  await menu.click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(names).toHaveText(['salt', '2 lb beef']);

  // The order and the check are kept.
  await expect(list.getByText('Saving…')).toHaveCount(0);
  await page.reload();
  const again = await openView(page, 'Shopping list');
  await expect(again.locator('.shopping-name')).toHaveText(['salt', '2 lb beef']);
  await expect(again.getByRole('checkbox', { name: '2 lb beef' })).toBeChecked();
});
