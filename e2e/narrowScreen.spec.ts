// The views, dialogs and shared page on the narrowest phone, end to end (see playwright.config.ts).
// Written from the agreed rules, not from the components, so a failure here means the app and the
// agreement differ, or that a name in words.ts is not the one on screen.
import type { Locator, Page } from '@playwright/test';
import { expect, recipeCardTitle, signIn } from './fixtures';
import { createRecipe, listItem, planEntry, saveList, savePlan } from './kitchenApi';
import { test, WEDNESDAY } from './kitchenFixtures';
import { PHOTO_HOST, SOURCE_HOST } from './traffic';
import { openRecipe, openView, pressForToken } from './views';
import { WORDS } from './words';

/** Everything that makes the page, or a part of it, wider than the screen. Empty when it fits. */
function tooWide(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const name = (el: Element) => `${el.tagName.toLowerCase()}.${el.getAttribute('class') ?? ''}`;
    const problems: string[] = [];
    const root = document.documentElement;
    if (root.scrollWidth > window.innerWidth) problems.push(`page is ${root.scrollWidth}px wide`);
    for (const el of document.body.querySelectorAll('*')) {
      if (el.matches('input, textarea, select')) continue;
      const scrolls = ['auto', 'scroll'].includes(getComputedStyle(el).overflowX);
      if (scrolls && el.scrollWidth > el.clientWidth + 1) problems.push(`${name(el)} scrolls sideways`);
      // Cut off instead of scrolling is no better: a button must be on the screen.
      const box = el.getBoundingClientRect();
      if (el.matches('button') && box.width > 0 && (box.right > window.innerWidth + 1 || box.left < -1)) {
        problems.push(`${name(el)} is partly off the screen`);
      }
    }
    return problems;
  });
}

const expectFits = (page: Page, what: string) => expect.poll(() => tooWide(page), { message: what }).toEqual([]);

/**
 * A window cuts off what is wider than it, which can still be on the screen: tooWide does not see
 * that. Nor does it see a text squeezed to a word a line by the buttons beside it.
 */
function questionProblems(question: Locator): Promise<string[]> {
  return question.evaluate((group) => {
    const panel = group.closest('.modal-panel')?.getBoundingClientRect();
    const text = document.getElementById(group.getAttribute('aria-labelledby') ?? '')?.getBoundingClientRect();
    if (!panel || !text) return ['the question or its window was not found'];
    const problems: string[] = [];
    for (const el of [group, ...group.querySelectorAll('*')]) {
      const box = el.getBoundingClientRect();
      if (box.left < panel.left - 1 || box.right > panel.right + 1) {
        problems.push(`${el.tagName.toLowerCase()}.${el.getAttribute('class') ?? ''} is cut off by the window`);
      }
    }
    if (text.width < panel.width / 2) problems.push(`the question is only ${Math.round(text.width)}px wide`);
    return problems;
  });
}

// Each is a whole journey with several reloads, so it gets longer than the configured 30 seconds.
test.describe.configure({ timeout: 60_000 });

test('a long recipe name stays whole in the narrowest week with seven columns', async ({ page, api }) => {
  const recipe = await createRecipe(api, 'Snickerdoodles', [['2', 'cups', 'flour']]);
  await savePlan(api, [planEntry('e2e-1', WEDNESDAY, recipe, 4)]);
  await page.setViewportSize({ width: 1100, height: 800 });
  await signIn(page);
  const title = (await openView(page, 'Meal plan')).getByRole('button', { name: recipe.title, exact: true });
  await expect(title).toBeVisible();
  const lines = () =>
    title.evaluate(async (button) => {
      // The font that comes with the page is wider than the one shown until it is there.
      await document.fonts.ready;
      const text = document.createRange();
      text.selectNodeContents(button);
      return new Set([...text.getClientRects()].map((part) => Math.round(part.top))).size;
    });
  await expect.poll(lines, { message: 'lines the one word takes' }).toBe(1);
});

test('nothing scrolls sideways on a 320 px wide screen', async ({ page, api, openLink }) => {
  const longWord = 'Rindfleischetikettierungsueberwachungssuppe';
  const recipe = await createRecipe(
    api,
    `E2E ${longWord} with roasted winter vegetables`,
    [['1 1/2', 'tablespoons', `${longWord.toLowerCase()} and freshly ground black pepper`]],
    { sourceUrl: `https://${SOURCE_HOST}/${longWord}`, imageUrl: `https://${PHOTO_HOST}/${longWord}.svg` }
  );
  await savePlan(api, [planEntry('e2e-1', WEDNESDAY, recipe, 100)]);
  await saveList(api, [
    { ...listItem('e2e-1', longWord.toLowerCase()), amount: '1 1/2', unit: 'tablespoons', sources: [recipe.title] },
    { ...listItem('e2e-2', 'salt'), checked: true },
  ]);
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page);

  await expect(recipeCardTitle(page, recipe.title)).toBeVisible();
  await expectFits(page, 'Recipes');
  const plan = await openView(page, 'Meal plan');
  await expect(plan.getByText(recipe.title)).toBeVisible();
  await expectFits(page, 'Meal plan');
  const list = await openView(page, 'Shopping list');
  await expect(list.getByRole('checkbox', { name: /salt/ })).toBeVisible();
  await expectFits(page, 'Shopping list');

  await openView(page, 'Recipes');
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Export recipes' })).toBeVisible();
  await expectFits(page, 'header menu');
  await page.keyboard.press('Escape');
  const opened = await openRecipe(page, recipe.title);
  await expectFits(page, 'recipe window');
  await opened.getByRole('button', { name: 'Delete Recipe' }).click();
  const question = opened.getByRole('group', { name: /^Delete/ });
  await expect(question).toBeVisible();
  await expectFits(page, 'delete question');
  await expect.poll(() => questionProblems(question), { message: 'delete question in its window' }).toEqual([]);
  await question.getByRole('button', { name: 'Cancel' }).click();
  await opened.getByRole('button', { name: 'Plan this recipe' }).click();
  const planForm = page.getByRole('dialog', { name: WORDS.planDialog });
  await expect(planForm).toBeVisible();
  await expectFits(page, 'plan dialog');
  await page.keyboard.press('Escape');
  await expect(planForm).toBeHidden();

  await opened.getByRole('button', { name: 'More actions' }).click();
  const shareItem = page.getByRole('menuitem', { name: 'Share recipe' });
  await expect(shareItem).toBeVisible();
  await expectFits(page, 'more menu');
  await shareItem.click();
  const share = page.getByRole('dialog', { name: WORDS.shareDialog });
  const token = await pressForToken(page, share, WORDS.createLink);
  await expectFits(page, 'share dialog with a link');

  const { page: shared } = await openLink(token);
  await shared.setViewportSize({ width: 320, height: 640 });
  await expect(shared.getByRole('heading', { name: recipe.title })).toBeVisible();
  await expectFits(shared, 'shared page');
  await shared.getByRole('button', { name: WORDS.showPhoto }).click();
  await expect(shared.getByRole('img', { name: recipe.title })).toBeVisible();
  await expectFits(shared, 'shared page with its photo');
});

test('a deleted recipe with a long name fits on a 320 px wide screen, in the bar and in its window', async ({ page, api }) => {
  const recipe = await createRecipe(api, 'E2E Rindfleischetikettierungsueberwachungssuppe with roasted vegetables', [
    ['1', 'cup', 'stock'],
  ]);
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page);
  const opened = await openRecipe(page, recipe.title);
  await opened.getByRole('button', { name: 'Delete Recipe' }).click();
  await opened.getByRole('button', { name: 'Confirm Delete' }).click();
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  await expect(undo).toBeInViewport({ ratio: 1 });
  await expectFits(page, 'the bar with Undo');

  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Recently deleted' }).click();
  const list = page.getByRole('dialog', { name: 'Recently deleted' });
  await expect(list.getByRole('button', { name: `Restore ${recipe.title}` })).toBeVisible();
  await expectFits(page, 'Recently deleted');
  await list.getByRole('button', { name: `Delete ${recipe.title} forever` }).click();
  const question = list.getByRole('group', { name: /^Delete .* forever\? This cannot be undone\.$/ });
  await expect(question).toBeVisible();
  await expectFits(page, 'delete forever question');
  await expect.poll(() => questionProblems(question), { message: 'delete forever question in its window' }).toEqual([]);
});
