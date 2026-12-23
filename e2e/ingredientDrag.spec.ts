// Dragging the recipe form's ingredients by their grips in a real browser, with a mouse and with a
// finger (see playwright.config.ts). What a cancelled drag, a second finger and the like do is in
// test/ingredientDrag.test.mjs; here is what needs a layout, real pointer capture and real scrolling.
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { expect, signIn, test } from './fixtures';
import { createRecipe } from './kitchenApi';
import { openRecipe } from './views';

const TITLE = 'E2E Drag Soup';

/** Opens the edit form of a new recipe with these ingredients. */
async function openForm(page: Page, api: APIRequestContext, items: string[]): Promise<Locator> {
  await createRecipe(api, TITLE, items.map((item) => ['1', 'cup', item]));
  await signIn(page);
  const recipe = await openRecipe(page, TITLE);
  await recipe.getByRole('button', { name: 'Edit Recipe', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Edit Recipe' });
  await expect(form).toBeVisible();
  return form;
}

const order = (form: Locator) =>
  form.locator('input[name="ingredientItem"]').evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value));

const grip = (form: Locator, item: string) => form.getByRole('button', { name: `Reorder ${item}`, exact: true });
const arrow = (form: Locator, item: string) => form.getByRole('button', { name: `Move ${item} up`, exact: true });

async function middleOf(element: Locator): Promise<{ x: number; y: number }> {
  const box = await element.boundingBox();
  if (!box) throw new Error('The element is not on the page.');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Whether the pointer can hit the element, which an element that is only there for screen readers fails. */
const canBePressed = (element: Locator) =>
  element.evaluate((el) => {
    const { left, top, width, height } = el.getBoundingClientRect();
    const hit = document.elementFromPoint(left + width / 2, top + height / 2);
    return hit !== null && el.contains(hit);
  });

async function save(form: Locator): Promise<void> {
  await form.getByRole('button', { name: 'Save Changes' }).click();
  await expect(form).toBeHidden();
}

async function storedOrder(api: APIRequestContext): Promise<string[]> {
  const res = await api.get('/api/recipes');
  expect(res.status(), await res.text()).toBe(200);
  const { recipes } = (await res.json()) as { recipes: { title: string; ingredients: { item: string }[] }[] };
  return recipes.find((recipe) => recipe.title === TITLE)?.ingredients.map((i) => i.item) ?? [];
}

test('a row dragged with the mouse lands where the space opened, and the order is saved', async ({ page, api }) => {
  const form = await openForm(page, api, ['flour', 'sugar', 'butter', 'eggs']);
  // From a text field, as after typing: the browser then takes the focus for the keyboard's.
  await form.getByRole('textbox', { name: 'Ingredient' }).last().click();
  await grip(form, 'flour').scrollIntoViewIfNeeded();
  const from = await middleOf(grip(form, 'flour'));
  const target = await middleOf(grip(form, 'butter'));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, from.y + 10);
  await page.mouse.move(target.x, target.y + 4, { steps: 8 });

  // Before the drop, the rows it passed have moved up and the last one has not.
  await expect.poll(async () => (await middleOf(grip(form, 'sugar'))).y).toBeCloseTo(from.y, 0);
  await expect.poll(async () => (await middleOf(grip(form, 'eggs'))).y).toBeGreaterThan(target.y + 20);
  expect(await order(form)).toEqual(['flour', 'sugar', 'butter', 'eggs']);

  await page.mouse.up();
  expect(await order(form)).toEqual(['sugar', 'butter', 'flour', 'eggs']);
  expect((await middleOf(grip(form, 'flour'))).y).toBeCloseTo(target.y, 0);
  await expect(grip(form, 'flour')).toBeFocused();
  expect(await canBePressed(arrow(form, 'flour')), 'only the keyboard shows the arrows by focus').toBe(false);

  await save(form);
  expect(await storedOrder(api)).toEqual(['sugar', 'butter', 'flour', 'eggs']);
});

test('the click that ends a drag is not a tap: after bringing the row back, and after Escape', async ({ page, api }) => {
  const form = await openForm(page, api, ['flour', 'sugar', 'butter']);
  await grip(form, 'flour').scrollIntoViewIfNeeded();
  const { x, y } = await middleOf(grip(form, 'flour'));
  for (const escape of [false, true]) {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 80, { steps: 4 });
    await expect.poll(async () => (await middleOf(grip(form, 'flour'))).y).toBeGreaterThan(y + 70);
    if (escape) await page.keyboard.press('Escape');
    await page.mouse.move(x, y, { steps: 4 });
    await page.mouse.up();
    await expect(grip(form, 'flour')).toHaveAttribute('aria-expanded', 'false');
    expect(await order(form)).toEqual(['flour', 'sugar', 'butter']);
  }
});

test('the arrows come into view for the keyboard, and for a click on the grip', async ({ page, api }) => {
  const form = await openForm(page, api, ['flour', 'sugar', 'butter']);
  const sugar = form.getByRole('textbox', { name: 'Ingredient' }).nth(1);
  expect(await canBePressed(arrow(form, 'sugar'))).toBe(false);

  await sugar.focus();
  await page.keyboard.press('Tab');
  await expect(arrow(form, 'sugar')).toBeFocused();
  expect(await canBePressed(arrow(form, 'sugar'))).toBe(true);
  await page.keyboard.press('Enter');
  expect(await order(form)).toEqual(['sugar', 'flour', 'butter']);

  await sugar.click();
  expect(await canBePressed(arrow(form, 'butter'))).toBe(false);
  const before = await middleOf(grip(form, 'butter'));
  await grip(form, 'butter').click();
  expect(await canBePressed(arrow(form, 'butter'))).toBe(true);
  expect(await canBePressed(arrow(form, 'sugar'))).toBe(false);
  expect(await middleOf(grip(form, 'butter')), 'the grip stays under the pointer').toEqual(before);
  await arrow(form, 'butter').click();
  expect(await order(form)).toEqual(['sugar', 'butter', 'flour']);
  await grip(form, 'butter').click();
  expect(await canBePressed(arrow(form, 'butter'))).toBe(false);
});

test.describe('with a finger on a phone', () => {
  test.use({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true });

  const TEN = ['flour', 'sugar', 'butter', 'eggs', 'milk', 'salt', 'yeast', 'honey', 'oats', 'raisins'];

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

  const scrolled = (form: Locator) => form.locator('.form-scroll').evaluate((el) => el.scrollTop);

  test('a row held at the bottom edge scrolls the form, and is dropped at the end of a long list', async ({ page, api }) => {
    const form = await openForm(page, api, TEN);
    await grip(form, 'flour').evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const start = await middleOf(grip(form, 'flour'));
    const view = await form.locator('.form-scroll').boundingBox();
    if (!view) throw new Error('The form does not scroll.');
    const bottom = view.y + view.height - 4;
    const before = await scrolled(form);

    const touch = await finger(page);
    await touch.down(start.x, start.y);
    await touch.move(start.x, start.y, bottom);
    // The finger is still; only the form moves, until the last row is in view.
    await expect.poll(async () => (await middleOf(grip(form, 'raisins'))).y).toBeLessThan(bottom);
    expect(await scrolled(form)).toBeGreaterThan(before);
    await expect.poll(async () => (await middleOf(grip(form, 'raisins'))).y).toBeLessThan((await middleOf(grip(form, 'flour'))).y);
    await touch.up();

    const moved = [...TEN.slice(1), 'flour'];
    await expect.poll(() => order(form)).toEqual(moved);
    await save(form);
    expect(await storedOrder(api)).toEqual(moved);
  });

  test('a finger on the row outside the grip scrolls the form and moves no row', async ({ page, api }) => {
    const form = await openForm(page, api, TEN);
    const item = form.getByRole('textbox', { name: 'Ingredient' }).nth(1);
    await item.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const { x, y } = await middleOf(item);
    const before = await scrolled(form);

    const touch = await finger(page);
    await touch.down(x, y);
    await touch.move(x, y, y - 200);
    await expect.poll(() => scrolled(form)).toBeGreaterThan(before + 100);
    await touch.up();
    expect(await order(form)).toEqual(TEN);
  });

  test('a tap on the grip shows finger-sized arrows and leaves the grip in its place', async ({ page, api }) => {
    const form = await openForm(page, api, ['flour', 'sugar', 'butter']);
    await grip(form, 'sugar').evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const before = await grip(form, 'sugar').boundingBox();
    expect(before).toMatchObject({ width: 44, height: 44 });

    await grip(form, 'sugar').tap();
    expect(await canBePressed(arrow(form, 'sugar'))).toBe(true);
    expect(await arrow(form, 'sugar').boundingBox()).toMatchObject({ width: 44, height: 44 });
    expect(await grip(form, 'sugar').boundingBox()).toEqual(before);
    await arrow(form, 'sugar').tap();
    expect(await order(form)).toEqual(['sugar', 'flour', 'butter']);
  });
});
