// Shared recipes, end to end: the owner's link and what a visitor to it gets (see
// playwright.config.ts). Written from the agreed rules, not from the components, so a failure here
// means the app and the agreement differ, or that a name in words.ts is not the one on screen.
import { expect, signIn } from './fixtures';
import { createRecipe, linkStatus } from './kitchenApi';
import { test } from './kitchenFixtures';
import { WEB_URL } from './support/servers';
import { apiPaths, FONT_HOSTS, otherHosts, PHOTO_HOST, SOURCE_HOST, watch } from './traffic';
import { openRecipe, pressForToken } from './views';
import { DEAD_LINK, WORDS } from './words';

// Fixed by the specification.
const SHARED_BY = 'Written by a RecipeVault user. RecipeVault has not checked it.';

// The API shares recipes only when it has an address for reports. playwright.config.ts must start
// it with Sharing__ReportEmail set to this one; without it every sharing test here fails.
const REPORT_EMAIL = 'report@example.com';

// Each is a whole journey with several reloads, so it gets longer than the configured 30 seconds.
test.describe.configure({ timeout: 60_000 });

test('a shared link shows the recipe without anything private, and stops when it should', async ({ page, api, openLink }) => {
  const privateNote = 'E2E-PRIVATE-NOTE do not show this';
  const recipe = await createRecipe(api, 'E2E Leek Tart', [['300', 'g', 'leeks']], {
    notes: privateNote,
    rating: 4,
    favorite: true,
    imageUrl: `https://${PHOTO_HOST}/tart.svg`,
    sourceUrl: `https://${SOURCE_HOST}/tart`,
  });
  await signIn(page);
  const opened = await openRecipe(page, recipe.title);
  await opened.getByRole('button', { name: 'Share recipe' }).click();
  const share = page.getByRole('dialog', { name: WORDS.shareDialog });
  const first = await pressForToken(page, share, WORDS.createLink);

  const visit = await openLink(first);
  const shared = visit.page;
  await expect(shared.getByRole('heading', { name: recipe.title })).toBeVisible();
  await expect(shared.getByText('leeks')).toBeVisible();
  await expect(shared.getByText('Cook it gently.')).toBeVisible();
  await expect(shared.getByText(SHARED_BY)).toBeVisible();
  await expect(shared.getByText(SOURCE_HOST).first()).toBeVisible();

  // A report goes to the site's owner by email and says which link it is about.
  const report = new URL((await shared.getByRole('link', { name: 'Report this recipe' }).getAttribute('href')) ?? '');
  expect(report.protocol).toBe('mailto:');
  expect(decodeURIComponent(report.pathname)).toBe(REPORT_EMAIL);
  expect(report.searchParams.get('subject')).toBeTruthy();
  expect(report.searchParams.get('body')).toContain(`${WEB_URL}/#share=${first}`);

  // The photo's site hears of the visitor only after they ask for the photo.
  expect(otherHosts(visit.requests, WEB_URL)).not.toContain(PHOTO_HOST);
  const showPhoto = shared.getByRole('button', { name: WORDS.showPhoto });
  await expect(shared.getByText(PHOTO_HOST).first()).toBeVisible();
  await showPhoto.click();
  await expect.poll(() => otherHosts(visit.requests, WEB_URL)).toContain(PHOTO_HOST);

  // Nothing private on the page, in its markup, or in any answer from the API.
  const answers = visit.responses.filter((res) => apiPaths([res.request()]).length > 0);
  const recipeAnswers = answers.filter((res) => new URL(res.url()).pathname === '/api/shared');
  expect(recipeAnswers.length).toBeGreaterThan(0);
  const texts = [await shared.content(), ...(await Promise.all(answers.map((res) => res.text())))];
  for (const text of texts) {
    for (const secret of [privateNote, 'E2E-PRIVATE-NOTE', 'local-dev-user', 'E2E Chef', 'local@recipevault', recipe.id]) {
      expect(text).not.toContain(secret);
    }
  }
  await expect(shared.locator('body')).not.toContainText(/\brat(ed|ing)\b/i);
  await expect(shared.getByLabel(/\brat(e|ed|ing)\b/i)).toHaveCount(0);
  const allowed = ['title', 'description', 'category', 'difficulty', 'prepTime', 'cookTime', 'servings', 'tags', 'ingredients', 'steps', 'imageUrl', 'sourceUrl'];
  for (const res of recipeAnswers) {
    const answer = (await res.json()) as { recipe: object; reportEmail: string };
    expect(Object.keys(answer).sort()).toEqual(['recipe', 'reportEmail']);
    expect(answer.reportEmail).toBe(REPORT_EMAIL);
    expect(Object.keys(answer.recipe).filter((key) => !allowed.includes(key))).toEqual([]);
    expect(res.headers()['cache-control']).toContain('no-store');
  }

  // Off: the link is dead, with the agreed words and no trace of the recipe.
  const turnedOff = page.waitForResponse((res) => res.request().method() === 'DELETE' && res.url().endsWith('/share'));
  await share.getByRole('button', { name: WORDS.turnOff }).click();
  expect((await turnedOff).status()).toBe(204);
  const dead = await openLink(first);
  await expect(dead.page.getByText(DEAD_LINK)).toBeVisible();
  await expect(dead.page.locator('body')).not.toContainText(recipe.title);

  // On again gives a new link; the old one stays dead.
  const second = await pressForToken(page, share, WORDS.createLink);
  expect(second).not.toBe(first);
  expect(await linkStatus(api, second)).toBe(200);
  expect(await linkStatus(api, first)).toBe(404);

  // Replacing a live link asks first, and then ends it at once.
  await share.getByRole('button', { name: WORDS.newLink }).click();
  await expect(share.getByText(/old link stops working/)).toBeVisible();
  expect(await linkStatus(api, second)).toBe(200);
  const third = await pressForToken(page, share, WORDS.replaceLink);
  expect([first, second]).not.toContain(third);
  await expect((await openLink(third)).page.getByRole('heading', { name: recipe.title })).toBeVisible();
  expect(await linkStatus(api, second)).toBe(404);
  expect(await linkStatus(api, first)).toBe(404);

  // Escape closes the share dialog only; then the recipe is deleted from its window.
  await page.keyboard.press('Escape');
  await expect(share).toBeHidden();
  await expect(opened).toBeVisible();
  await opened.getByRole('button', { name: 'Delete Recipe' }).click();
  await opened.getByRole('button', { name: 'Confirm Delete' }).click();
  await expect(opened).toBeHidden();
  await expect((await openLink(third)).page.getByText(DEAD_LINK)).toBeVisible();
});

test('the token is in no address, and a shared page needs no sign-in and no Microsoft host', async ({
  page,
  api,
  openLink,
  microsoftSite,
}) => {
  const recipe = await createRecipe(api, 'E2E Plum Cake', [['500', 'g', 'plums']]);
  const owner = watch(page.context());
  await signIn(page);
  const opened = await openRecipe(page, recipe.title);
  await opened.getByRole('button', { name: 'Share recipe' }).click();
  const token = await pressForToken(page, page.getByRole('dialog', { name: WORDS.shareDialog }), WORDS.createLink);

  // On the site with Microsoft sign-in, where a page that started it would be caught.
  const visit = await openLink(token, microsoftSite);
  await expect(visit.page.getByRole('heading', { name: recipe.title })).toBeVisible();
  await visit.page.waitForLoadState('networkidle');

  expect(otherHosts(visit.requests, microsoftSite).filter((host) => !FONT_HOSTS.includes(host))).toEqual([]);
  expect(visit.requests.map((r) => r.url()).filter((url) => /msal/i.test(url)), 'the Microsoft library is not loaded').toEqual([]);
  expect(apiPaths(visit.requests)).toContain('/api/shared');
  // The health check may wake a sleeping API; it says nothing about anyone.
  expect(apiPaths(visit.requests).filter((p) => p !== '/api/shared' && p !== '/api/health')).toEqual([]);

  // The browser does not report the part after # as sent, so a request's own address is checked
  // without it, and the page's address is the only place it may be.
  for (const request of [...owner.requests, ...visit.requests]) {
    const headers = await request.allHeaders();
    expect(request.url().split('#')[0]).not.toContain(token);
    expect(headers['referer'] ?? '').not.toContain(token);
    if (visit.requests.includes(request)) expect(headers['authorization']).toBeUndefined();
  }
});
