// Dragging the shopping list's rows by their grips in a real browser, with a mouse and with a finger.
// Where every drop lands and what ends a drag without one is in test/shoppingListDrag.test.mjs; here
// is what needs a layout, real pointer capture and real scrolling of the page.
import type { Locator, Page } from '@playwright/test';
import { expect } from './fixtures';
import { test } from './kitchenFixtures';
import { openView } from './views';

const STORAGE_KEY = 'recipe-vault.shopping-list.v1.demo-user';

/** More rows than fit on any screen used here. */
const MANY = Array.from({ length: 24 }, (_, index) => `item ${String.fromCharCode(97 + index)}`);

async function openList(page: Page, site: string): Promise<Locator> {
  await page.goto(`${site}/?demo`);
  const list = await openView(page, 'Shopping list');
  // The web fonts change the height of what is above the list.
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  return list;
}

/** The list with these items typed in. */
async function typeList(page: Page, site: string, items: string[]): Promise<Locator> {
  const list = await openList(page, site);
  for (const item of items) {
    await list.getByLabel('Add an item').fill(item);
    await list.getByLabel('Add an item').press('Enter');
  }
  await expect(names(list)).toHaveText(items);
  return list;
}

/** The list with many items, already stored when the page opens. */
async function openLongList(page: Page, site: string): Promise<Locator> {
  const items = MANY.map((item, index) => ({ id: `item-${1000 + index}-aaaa`, amount: '', unit: '', item, checked: false, sources: [] }));
  await page.addInitScript(
    ([key, stored]) => {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, stored);
    },
    [STORAGE_KEY, JSON.stringify({ items })] as const
  );
  const list = await openList(page, site);
  await expect(names(list)).toHaveText(MANY);
  return list;
}

const names = (list: Locator) => list.locator('.shopping-name');
const grip = (list: Locator, item: string) => list.getByRole('button', { name: `Reorder ${item}`, exact: true });
const arrow = (list: Locator, item: string, way: 'up' | 'down') =>
  list.getByRole('button', { name: `Move ${item} ${way}`, exact: true });

const storedItems = (page: Page) =>
  page.evaluate((key) => {
    const { items } = JSON.parse(localStorage.getItem(key) ?? '{"items":[]}') as { items: { item: string }[] };
    return items.map(({ item }) => item);
  }, STORAGE_KEY);

const scrolled = (page: Page) => page.evaluate(() => window.scrollY);
const toCenter = (element: Locator) => element.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));

async function boxOf(element: Locator) {
  const box = await element.boundingBox();
  if (!box) throw new Error('The element is not on the page.');
  return box;
}

async function middleOf(element: Locator): Promise<{ x: number; y: number }> {
  const box = await boxOf(element);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Whether the pointer can hit the element, which one that is clipped out of view fails. */
const canBePressed = (element: Locator) =>
  element.evaluate((el) => {
    const { left, top, width, height } = el.getBoundingClientRect();
    const hit = document.elementFromPoint(left + width / 2, top + height / 2);
    return hit !== null && el.contains(hit);
  });

test('a row dragged with the mouse lands where the space opened, and stays there', async ({ page, microsoftSite }) => {
  // High enough for the whole list, so that nothing scrolls meanwhile.
  await page.setViewportSize({ width: 1280, height: 1100 });
  const list = await typeList(page, microsoftSite, ['milk', 'beef', 'salt', 'rice']);
  expect(await canBePressed(arrow(list, 'beef', 'up')), 'the arrows are always there on a computer').toBe(true);
  const from = await middleOf(grip(list, 'milk'));
  const target = await middleOf(grip(list, 'salt'));
  const last = await middleOf(grip(list, 'rice'));

  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, from.y + 10);
  await page.mouse.move(target.x, target.y + 6, { steps: 8 });
  // Before the drop, the rows it passed have moved up a place and the last one has not. The line
  // between two rows makes a difference of a pixel.
  const distance = async (item: string, y: number) => Math.abs((await middleOf(grip(list, item))).y - y);
  const second = from.y + (target.y - from.y) / 2;
  await expect.poll(() => distance('beef', from.y)).toBeLessThanOrEqual(2);
  await expect.poll(() => distance('salt', second)).toBeLessThanOrEqual(2);
  expect(await distance('rice', last.y)).toBeLessThanOrEqual(2);
  await expect(names(list)).toHaveText(['milk', 'beef', 'salt', 'rice']);

  await page.mouse.up();
  const moved = ['beef', 'salt', 'milk', 'rice'];
  await expect(names(list)).toHaveText(moved);
  expect(await distance('milk', target.y)).toBeLessThanOrEqual(2);
  await expect(grip(list, 'milk')).toBeFocused();

  await expect.poll(() => storedItems(page)).toEqual(moved);
  await page.reload();
  await expect(names(await openView(page, 'Shopping list'))).toHaveText(moved);
});

test('a row held right under the header scrolls the page up, and is dropped at the start', async ({ page, microsoftSite }) => {
  const list = await openLongList(page, microsoftSite);
  const [first] = MANY;
  const last = MANY[MANY.length - 1];
  await toCenter(grip(list, last));
  const before = await scrolled(page);
  const header = await boxOf(page.locator('.top-nav'));
  expect(header.y, 'the header stays over the page').toBe(0);
  const start = await middleOf(grip(list, last));
  const edge = header.height + 6;

  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x, edge, { steps: 8 });
  // The mouse is still; the page moves until the first row has made room below the pointer.
  await expect.poll(async () => (await middleOf(grip(list, first))).y).toBeGreaterThan(edge);
  expect(await scrolled(page)).toBeLessThan(before);
  await page.mouse.up();
  await expect(names(list)).toHaveText([last, ...MANY.slice(0, -1)]);
});

test.describe('with a finger on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  /** Real touches, sent by the browser itself: unlike a script's events, they scroll the page. */
  async function finger(page: Page) {
    const browser = await page.context().newCDPSession(page);
    const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: { x: number; y: number }[]) =>
      browser.send('Input.dispatchTouchEvent', { type, touchPoints });
    return {
      down: (x: number, y: number) => send('touchStart', [{ x, y }]),
      async move(x: number, from: number, to: number) {
        for (let step = 1; step <= 8; step++) await send('touchMove', [{ x, y: from + ((to - from) * step) / 8 }]);
      },
      up: () => send('touchEnd', []),
    };
  }

  test('a row held at the bottom edge scrolls the page, and is dropped at the end of a long list', async ({ page, microsoftSite }) => {
    const list = await openLongList(page, microsoftSite);
    const [first] = MANY;
    const last = MANY[MANY.length - 1];
    await toCenter(grip(list, first));
    const before = await scrolled(page);
    const start = await middleOf(grip(list, first));
    const bottom = 844 - 4;
    expect((await middleOf(grip(list, last))).y, 'the list is longer than the screen').toBeGreaterThan(844);

    const touch = await finger(page);
    await touch.down(start.x, start.y);
    await touch.move(start.x, start.y, bottom);
    // The finger is still; the page moves until the last row is in view and has made room.
    await expect
      .poll(async () => (await middleOf(grip(list, first))).y - (await middleOf(grip(list, last))).y)
      .toBeGreaterThan(40);
    expect(await scrolled(page)).toBeGreaterThan(before);
    await touch.up();

    const moved = [...MANY.slice(1), first];
    await expect(names(list)).toHaveText(moved);
    await expect.poll(() => storedItems(page)).toEqual(moved);
  });

  test('a finger on the row outside the grip scrolls the page and moves nothing', async ({ page, microsoftSite }) => {
    const list = await openLongList(page, microsoftSite);
    const name = names(list).nth(5);
    await toCenter(name);
    const { x, y } = await middleOf(name);
    const before = await scrolled(page);

    const touch = await finger(page);
    await touch.down(x, y);
    await touch.move(x, y, y - 200);
    await expect.poll(() => scrolled(page)).toBeGreaterThan(before + 100);
    await touch.up();
    await expect(names(list)).toHaveText(MANY);
    await expect(list.getByRole('checkbox', { checked: true })).toHaveCount(0);
    expect(await storedItems(page)).toEqual(MANY);
  });

  test('a tap on the grip shows finger-sized arrows and leaves the grip in its place', async ({ page, microsoftSite }) => {
    const beef = '2 lb extra lean minced beef';
    const list = await typeList(page, microsoftSite, ['milk', beef, 'salt']);
    await expect(list.getByText('Drag the dots to reorder, or press them for arrows.')).toBeVisible();
    await toCenter(grip(list, beef));
    expect(await canBePressed(arrow(list, beef, 'up'))).toBe(false);
    const before = await boxOf(grip(list, beef));
    expect(before).toMatchObject({ width: 44, height: 44 });

    await grip(list, beef).tap();
    await expect(grip(list, beef)).toHaveAttribute('aria-expanded', 'true');
    expect(await boxOf(grip(list, beef))).toEqual(before);
    for (const way of ['up', 'down'] as const) {
      expect(await canBePressed(arrow(list, beef, way))).toBe(true);
      const box = await boxOf(arrow(list, beef, way));
      expect(box).toMatchObject({ width: 44, height: 44 });
      expect(box.y, 'on a line of their own').toBeGreaterThanOrEqual(before.y + before.height);
    }
    expect(await canBePressed(arrow(list, 'salt', 'up')), 'only the row that was tapped').toBe(false);

    // Also on the narrowest phone.
    await page.setViewportSize({ width: 320, height: 844 });
    await toCenter(grip(list, beef));
    expect(await canBePressed(arrow(list, beef, 'up'))).toBe(true);
    expect(await canBePressed(arrow(list, beef, 'down'))).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

    await arrow(list, beef, 'up').tap();
    await expect(names(list)).toHaveText([beef, 'milk', 'salt']);

    // The Tab key brings a row's arrows into view without a tap.
    expect(await canBePressed(arrow(list, 'salt', 'up'))).toBe(false);
    await list.getByRole('checkbox', { name: 'salt' }).focus();
    await page.keyboard.press('Tab');
    expect(await canBePressed(arrow(list, 'salt', 'up'))).toBe(true);
  });

  test('after an edit saved with Enter, the next tap on another row counts', async ({ page, microsoftSite }) => {
    const list = await typeList(page, microsoftSite, ['milk', 'salt', 'tea']);
    const menu = list.getByRole('button', { name: 'More actions for milk' });
    await menu.tap();
    await page.getByRole('menuitem', { name: 'Edit' }).tap();
    await list.getByLabel('Item', { exact: true }).press('Enter');
    await expect(menu).toBeFocused();
    expect(await canBePressed(arrow(list, 'milk', 'up')), 'nobody asked for the arrows').toBe(false);

    await list.getByRole('checkbox', { name: 'tea' }).tap();
    await expect(list.getByRole('checkbox', { name: 'tea' })).toBeChecked();
  });
});
