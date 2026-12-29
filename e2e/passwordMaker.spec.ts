// The password maker on the sign-in card, end to end (see playwright.config.ts): the password goes to
// another site's page through the browser's own clipboard and keyboard, and nowhere else.
import type { BrowserContext, Page } from '@playwright/test';
import { expect } from './fixtures';
import { test } from './kitchenFixtures';
import { watch } from './traffic';

const sectionTitle = (page: Page) => page.getByRole('button', { name: 'New here? Make a strong password' });
const copyButton = (page: Page) => page.getByRole('button', { name: 'Copy', exact: true });

/** Opens the sign-in card, and the section on it that is closed at first. */
async function openMaker(page: Page, site: string): Promise<void> {
  await page.goto(site);
  await expect(sectionTitle(page)).toBeVisible();
  await expect(copyButton(page)).toBeHidden();
  await page.waitForLoadState('networkidle');
}

/** Pastes with the keyboard into the password field of another page, and gives what arrived there. */
async function pasteElsewhere(context: BrowserContext): Promise<string> {
  const signUp = await context.newPage();
  await signUp.setContent('<label>Password <input type="password"></label>');
  const field = signUp.getByLabel('Password');
  await field.click();
  await signUp.keyboard.press('ControlOrMeta+V');
  await expect(field).toHaveValue(/^\S{16}$/);
  return field.inputValue();
}

/** All that the browser keeps for the site. */
async function kept(page: Page): Promise<unknown> {
  return {
    state: await page.context().storageState({ indexedDB: true }),
    session: await page.evaluate(() => ({ ...sessionStorage })),
    history: await page.evaluate(() => [history.length, JSON.stringify(history.state)]),
  };
}

test('a copied password arrives on the sign-up page, and the site neither keeps nor sends it', async ({
  page,
  context,
  microsoftSite,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: microsoftSite });
  const seen = watch(context);
  await openMaker(page, microsoftSite);
  const before = { url: page.url(), kept: await kept(page), requests: seen.requests.length };

  await sectionTitle(page).click();
  await copyButton(page).click();
  await expect(page.getByText(/^Copied/)).toBeVisible();
  const password = await pasteElsewhere(context);

  // Back on the card it is still the same one.
  await page.bringToFront();
  await expect(page.getByText(password, { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Show password' }).click();
  await expect(page.getByText(password, { exact: true })).toBeVisible();

  expect(page.url()).toBe(before.url);
  expect(await kept(page)).toEqual(before.kept);
  // The page may fetch one of the site's own fonts for what it now shows, and nothing else.
  const { origin } = new URL(page.url());
  const ownFont = (url: string) => new URL(url).origin === origin && new URL(url).pathname.endsWith('.woff2');
  const later = seen.requests.slice(before.requests).map((request) => request.url());
  expect(later.filter((url) => !ownFont(url))).toEqual([]);
  expect(later.filter((url) => url.includes(password) || url.includes(encodeURIComponent(password)))).toEqual([]);
});

test('in a browser that refuses, the password it selected is copied with the keyboard', async ({
  page,
  context,
  microsoftSite,
}) => {
  await page.addInitScript(() => {
    navigator.clipboard.writeText = () => Promise.reject(new DOMException('Refused by the test', 'NotAllowedError'));
  });
  await openMaker(page, microsoftSite);
  await sectionTitle(page).click();
  await copyButton(page).click();
  await expect(page.getByText(/did not allow copying/)).toBeVisible();
  await page.keyboard.press('ControlOrMeta+C');

  const password = await pasteElsewhere(context);
  await page.bringToFront();
  await expect(page.getByText(password, { exact: true })).toBeVisible();
});
