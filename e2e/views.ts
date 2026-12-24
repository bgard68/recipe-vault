// Steps on the screen that more than one test file takes: the views, a recipe's window, the share
// dialog and the account window.
import type { Locator, Page } from '@playwright/test';
import { expect, recipeCardTitle } from './fixtures';

type View = 'Recipes' | 'Meal plan' | 'Shopping list';

/** Opens a view from the row under the header and returns its content. */
export async function openView(page: Page, view: View): Promise<Locator> {
  const button = page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: view, exact: true });
  await button.click();
  await expect(button).toHaveAttribute('aria-current', 'page');
  const main = page.getByRole('main', { name: view });
  await expect(main).toBeVisible();
  return main;
}

export async function openRecipe(page: Page, title: string): Promise<Locator> {
  const cardTitle = recipeCardTitle(page, title);
  await expect(cardTitle).toBeVisible();
  // The web fonts change the height of the cards: a click while they come in can miss the title.
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await cardTitle.click();
  const recipe = page.getByRole('dialog', { name: title });
  await expect(recipe).toBeVisible();
  return recipe;
}

export const message = (page: Page, text: string) => page.getByRole('status').filter({ hasText: text });

/** Turns sharing on, or replaces the link, and returns the token the API answered with. */
export async function pressForToken(page: Page, dialog: Locator, button: RegExp): Promise<string> {
  const answer = page.waitForResponse(
    (res) => res.request().method() === 'POST' && /\/api\/recipes\/[^/]+\/share$/.test(new URL(res.url()).pathname)
  );
  await dialog.getByRole('button', { name: button }).click();
  const res = await answer;
  expect(res.status()).toBe(200);
  const { token } = (await res.json()) as { token: string };
  expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  // The dialog shows this link, as text or in a field to copy from.
  await expect
    .poll(() =>
      dialog.evaluate((el) => [(el as HTMLElement).innerText, ...[...el.querySelectorAll('input')].map((i) => i.value)].join('\n'))
    )
    .toContain(`/#share=${token}`);
  return token;
}

type DeleteChoice = 'Everything' | 'Recipes' | 'Meal plan' | 'Shopping list';

/** Deletes the chosen parts through the account window; `button` is the delete button's exact name. */
export async function deleteMyData(page: Page, kind: 'account' | 'demo', choices: DeleteChoice[], button: string): Promise<void> {
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  await page.getByRole('button', { name: kind === 'demo' ? 'Delete My Demo Data…' : 'Delete My Data…' }).click();
  const dialog = page.getByRole('dialog', { name: kind === 'demo' ? 'Delete my demo data' : 'Delete my data' });
  // Nothing is chosen for the user, and typing the word is not enough.
  const boxes = dialog.getByRole('group', { name: 'Choose what to delete' }).getByRole('checkbox');
  await expect(boxes).toHaveCount(4);
  for (const box of await boxes.all()) await expect(box).not.toBeChecked();
  await dialog.getByRole('textbox').fill('DELETE');
  await expect(dialog.getByRole('button', { name: 'Delete', exact: true })).toBeDisabled();
  // A name starts with its part; a count may follow it.
  for (const choice of choices) await dialog.getByRole('checkbox', { name: new RegExp(`^${choice}`) }).check();
  await dialog.getByRole('button', { name: button, exact: true }).click();
  await expect(dialog).toBeHidden();
}
