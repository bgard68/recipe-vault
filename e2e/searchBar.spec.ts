// The search box and the filters under it, where a real browser decides: what the panel lies over,
// the Tab order, and what Escape does to a search field (see playwright.config.ts).
import { expect, recipeList, signIn, test } from './fixtures';

test('the filters open over the recipes, which stay where they are, and under the header', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 500 });
  await signIn(page);
  const card = recipeList(page).getByRole('article').first();
  await expect(card).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const before = await card.boundingBox();

  await page.getByRole('searchbox', { name: 'Search recipes' }).click();
  const panel = page.getByRole('group', { name: 'Filter recipes' });
  await expect(panel).toBeVisible();
  expect(await card.boundingBox()).toEqual(before);

  /** What is on top at the middle of the "Favorites" choice, under the types in the panel. */
  const onTop = () =>
    panel.getByRole('button', { name: 'Favorites' }).evaluate((button) => {
      const box = button.getBoundingClientRect();
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      if (top?.closest('header')) return 'header';
      return button.contains(top) ? 'panel' : `${top?.tagName}.${top?.className}`;
    });
  expect(await onTop()).toBe('panel');
  // The header stays on screen while the page scrolls, and the panel goes behind it.
  await panel.getByRole('button', { name: 'Favorites' }).evaluate((button) => {
    window.scrollBy({ top: button.getBoundingClientRect().top - 10, behavior: 'instant' });
  });
  expect(await onTop()).toBe('header');
});

test('a phone offers five tags, and the arrow keys pass over the ones it hides', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page);
  const field = page.getByRole('searchbox', { name: 'Search recipes' });
  await expect(field).toHaveAttribute('placeholder', /#tag/);
  // The hint is whole: none of it is cut off.
  expect(await field.evaluate((input) => input.scrollWidth <= input.clientWidth)).toBe(true);

  await field.click();
  const tags = page.getByRole('group', { name: 'Tags' }).getByRole('button');
  await expect(tags).toHaveCount(5);
  await tags.last().focus();
  await page.keyboard.press('ArrowRight');
  await expect(tags.last()).toBeFocused();
  await page.setViewportSize({ width: 1000, height: 640 });
  await expect(tags).toHaveCount(8);
  await page.keyboard.press('ArrowRight');
  await expect(tags.nth(5)).toBeFocused();
});

test('a filter is chosen by keyboard alone, and Escape keeps the typed text', async ({ page }) => {
  await signIn(page);
  const field = page.getByRole('searchbox', { name: 'Search recipes' });
  const panel = page.getByRole('group', { name: 'Filter recipes' });
  await field.click();
  await page.keyboard.type('di');
  await expect(panel).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(field).toHaveValue('di');

  await page.keyboard.type('n');
  await expect(panel.getByRole('button')).toHaveText(['Dinner']);
  // Past the clear button, which is in the box.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(panel.getByRole('button', { name: 'Dinner' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Remove Dinner filter' })).toBeVisible();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('');
  await expect(panel).toBeHidden();
  await expect(page).toHaveURL(/\/$/);
});
