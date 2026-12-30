// Send in a real browser, on the narrowest phone. The device's own menu cannot be driven from a test, so a
// stand-in keeps what it is given, and whether the browser would have opened it: only straight from a press.
import type { Locator, Page } from '@playwright/test';
import { expect, SAMPLE_TITLES } from './fixtures';
import { test, WEDNESDAY } from './kitchenFixtures';
import { openRecipe, openView } from './views';
import { WORDS } from './words';

interface Sent {
  text?: string;
  pressed: boolean;
}

const sentBy = (page: Page) => page.evaluate(() => (window as unknown as { sent: Sent[] }).sent);

async function expectOnScreen(button: Locator): Promise<void> {
  await expect(button).toBeVisible();
  const box = await button.boundingBox();
  expect(box && box.x >= 0 && box.x + box.width <= 320, 'the button is within the screen').toBe(true);
}

test('a recipe, a week and the shopping list are sent from a 320 px phone', async ({ page, microsoftSite }) => {
  await page.addInitScript(() => {
    const sent: Sent[] = [];
    Object.assign(window, { sent });
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: async ({ text }: ShareData) => {
        sent.push({ text, pressed: navigator.userActivation.isActive });
      },
    });
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(`${microsoftSite}/?demo`);

  // From the phone's menu, which closes and goes back a step in the history as it is chosen.
  const title = SAMPLE_TITLES[0];
  const opened = await openRecipe(page, title);
  await opened.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Send recipe' }).click();
  await expect.poll(async () => (await sentBy(page)).length).toBe(1);
  await expect(opened).toBeVisible();
  await opened.getByRole('button', { name: 'Add to shopping list' }).click();
  await opened.getByRole('button', { name: 'Plan this recipe' }).click();
  const form = page.getByRole('dialog', { name: WORDS.planDialog });
  await form.getByLabel(WORDS.dayField).fill(WEDNESDAY);
  await form.getByRole('button', { name: WORDS.savePlan }).click();
  await expect(form).toBeHidden();
  await opened.getByRole('button', { name: 'Close', exact: true }).click();

  const list = await openView(page, 'Shopping list');
  const send = list.getByRole('button', { name: 'Send', exact: true });
  await expectOnScreen(send);
  await send.click();
  await expect.poll(async () => (await sentBy(page)).length).toBe(2);

  const plan = await openView(page, 'Meal plan');
  const sendWeek = plan.getByRole('button', { name: 'Send this week' });
  await expectOnScreen(sendWeek);
  await sendWeek.click();
  await expect.poll(async () => (await sentBy(page)).length).toBe(3);
  await plan.getByRole('button', { name: 'Next week' }).click();
  await expect(sendWeek).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  const [recipe, items, week] = await sentBy(page);
  expect(recipe.text).toContain(`${title}\n4 servings\n\nIngredients\n- `);
  expect(recipe.text).toContain('\n\nDirections\n1. ');
  expect(items.text).toMatch(/^Shopping list\n\n- /);
  expect(week.text).toMatch(new RegExp(`^Meal plan: .+\\n\\n.*Wednesday.*\\n- ${title}, 4 servings$`));
  expect([recipe.pressed, items.pressed, week.pressed]).toEqual([true, true, true]);
});
