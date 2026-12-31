// End-to-end journeys through the real UI and the real API (see playwright.config.ts). Each test
// starts from the sample recipes only (the automatic `api` fixture resets them) and checks the
// outcome both on screen after a reload and, where it matters, in what the API itself holds.
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, listRecipes, recipeCardTitle, recipeList, SAMPLE_TITLES, signIn, test } from './fixtures';
import { openRecipe } from './views';

/** A recipe body as POST /api/recipes takes it; the tests create their starting recipe this way. */
function recipeBody(title: string, tags: string[]) {
  return {
    title,
    description: 'Made by the E2E tests.',
    category: 'Dinner',
    difficulty: 'Easy',
    prepTime: 5,
    cookTime: 10,
    servings: 2,
    rating: 0,
    favorite: false,
    tags,
    ingredients: [{ id: 'ing-1', amount: '1', unit: 'cup', item: 'rice' }],
    steps: ['Cook the rice.'],
    notes: '',
  };
}

async function createThroughApi(api: APIRequestContext, title: string, tags: string[] = ['e2e']) {
  const res = await api.post('/api/recipes', { data: recipeBody(title, tags) });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()) as { id: string };
}

/** Waits for the next successful update (PUT) of a recipe, so a reload cannot race the save. */
function nextRecipeUpdate(page: Page) {
  return page.waitForResponse(
    (res) => res.request().method() === 'PUT' && res.url().includes('/api/recipes/') && res.ok()
  );
}

test('the signed-in user sees the sample recipes', async ({ page }) => {
  await signIn(page);

  for (const title of SAMPLE_TITLES) {
    await expect(recipeCardTitle(page, title)).toBeVisible();
  }
  await expect(recipeList(page).getByRole('article')).toHaveCount(SAMPLE_TITLES.length);
  await expect(page.getByText(`${SAMPLE_TITLES.length} saved recipes`)).toBeVisible();
});

test('the photo of a sample is on its card and at the top of the open recipe', async ({ page }) => {
  await signIn(page);
  const title = SAMPLE_TITLES[0];
  await expect(recipeList(page).getByRole('img', { name: title })).toBeInViewport();

  const opened = await openRecipe(page, title);
  // In the viewport, not only visible: a photo that its frame cuts off entirely counts as visible.
  await expect(opened.getByRole('img', { name: title })).toBeInViewport();
});

test('a recipe created through the form is listed and survives a reload', async ({ page, api }) => {
  const title = 'E2E Coconut Rice';
  await signIn(page);

  await page.getByRole('button', { name: 'New Recipe' }).click();
  const form = page.getByRole('dialog', { name: 'Add New Recipe' });
  await form.getByLabel('Title *').fill(title);
  await form.getByLabel('Short Description').fill('Rice simmered in coconut milk.');
  await form.getByLabel('Category').selectOption('Side');
  // The comma adds the first one; the second is saved from the field, without an Enter.
  await form.getByRole('textbox', { name: 'Tags' }).fill('e2e-coconut, side');
  await expect(form.getByRole('button', { name: 'Remove e2e-coconut' })).toBeVisible();
  await form.getByRole('textbox', { name: 'Ingredient' }).fill('jasmine rice');
  await form.getByPlaceholder('Step 1...').fill('Simmer everything for 15 minutes.');
  await form.getByRole('button', { name: 'Create Recipe' }).click();

  await expect(form).toBeHidden();
  await expect(recipeCardTitle(page, title)).toBeVisible();

  await page.reload();
  await expect(recipeCardTitle(page, title)).toBeVisible();
  await expect(recipeList(page).getByRole('article')).toHaveCount(SAMPLE_TITLES.length + 1);

  const saved = (await listRecipes(api)).find((r) => r.title === title);
  expect(saved?.tags).toEqual(['e2e-coconut', 'side']);
});

test('an edited recipe keeps its changes after a reload', async ({ page, api }) => {
  const { id } = await createThroughApi(api, 'E2E Plain Toast');
  await signIn(page);

  const dialog = await openRecipe(page, 'E2E Plain Toast');
  await dialog.getByRole('button', { name: 'Edit Recipe', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Edit Recipe' });
  await expect(form.getByLabel('Title *')).toHaveValue('E2E Plain Toast');
  await form.getByLabel('Title *').fill('E2E Garlic Toast');
  await expect(form.getByRole('button', { name: 'Remove e2e', exact: true })).toBeVisible();
  await form.getByRole('textbox', { name: 'Tags' }).fill('garlic');
  await page.keyboard.press('Enter');
  await expect(form.getByRole('button', { name: 'Remove garlic' })).toBeVisible();
  await form.getByRole('button', { name: 'Save Changes' }).click();

  await expect(form).toBeHidden();
  await expect(recipeCardTitle(page, 'E2E Garlic Toast')).toBeVisible();

  await page.reload();
  await expect(recipeCardTitle(page, 'E2E Garlic Toast')).toBeVisible();
  await expect(recipeCardTitle(page, 'E2E Plain Toast')).toHaveCount(0);

  const saved = (await listRecipes(api)).find((r) => r.id === id);
  expect(saved).toMatchObject({ title: 'E2E Garlic Toast', tags: ['e2e', 'garlic'] });
});

test('emptying the photo and source links removes them', async ({ page, api }) => {
  const res = await api.post('/api/recipes', {
    data: {
      ...recipeBody('E2E Linked Soup', ['e2e']),
      imageUrl: 'https://example.com/soup.jpg',
      sourceUrl: 'https://example.com/soup',
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  const { id } = (await res.json()) as { id: string };
  await signIn(page);

  const dialog = await openRecipe(page, 'E2E Linked Soup');
  await dialog.getByRole('button', { name: 'Edit Recipe', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Edit Recipe' });
  await expect(form.getByLabel('Photo URL (optional)')).toHaveValue('https://example.com/soup.jpg');
  await expect(form.getByLabel('Source URL (optional)')).toHaveValue('https://example.com/soup');
  await form.getByLabel('Photo URL (optional)').fill('');
  await form.getByLabel('Source URL (optional)').fill('');
  const saved = nextRecipeUpdate(page);
  await form.getByRole('button', { name: 'Save Changes' }).click();
  await saved;
  await expect(form).toBeHidden();

  const stored = (await listRecipes(api)).find((r) => r.id === id);
  expect(stored?.title).toBe('E2E Linked Soup');
  expect(stored?.imageUrl ?? null).toBeNull();
  expect(stored?.sourceUrl ?? null).toBeNull();

  // And the page shows the cleared links after a reload, not the old ones.
  await page.reload();
  const reopened = await openRecipe(page, 'E2E Linked Soup');
  await reopened.getByRole('button', { name: 'Edit Recipe', exact: true }).click();
  await expect(form.getByLabel('Photo URL (optional)')).toHaveValue('');
  await expect(form.getByLabel('Source URL (optional)')).toHaveValue('');
});

test('favoriting and rating a recipe are saved', async ({ page, api }) => {
  const title = 'E2E Lentil Soup';
  const { id } = await createThroughApi(api, title);
  await signIn(page);

  const dialog = await openRecipe(page, title);
  const favorite = dialog.getByRole('button', { name: 'Toggle favorite' });
  const favoriteSaved = nextRecipeUpdate(page);
  await favorite.click();
  await favoriteSaved;
  // The dialog shows the saved recipe before it is rated, so the rating is sent from it.
  await expect(favorite).toHaveAttribute('title', 'Remove from favorites');

  const ratingSaved = nextRecipeUpdate(page);
  await dialog.getByRole('button', { name: 'Rate 4 stars' }).click();
  await ratingSaved;

  await page.reload();
  // `has` is matched inside each card, so it is built from the page, not from the list.
  const card = recipeList(page)
    .getByRole('article')
    .filter({ has: page.getByRole('button', { name: title, exact: true }) });
  await expect(card.getByRole('button', { name: 'Remove from favorites' })).toHaveAttribute('aria-pressed', 'true');
  await expect(card.getByLabel('Rated 4 out of 5')).toBeVisible();

  // Both saved together: the rating did not undo the favorite.
  const saved = (await listRecipes(api)).find((r) => r.id === id);
  expect(saved).toMatchObject({ favorite: true, rating: 4 });
});

test('search finds a recipe by its title and by its tag', async ({ page, api }) => {
  const title = 'E2E Saffron Risotto';
  await createThroughApi(api, title, ['e2e-golden']);
  await signIn(page);
  const search = page.getByRole('searchbox', { name: 'Search recipes' });
  const cards = recipeList(page).getByRole('article');

  await search.fill('saffron risotto');
  await expect(recipeCardTitle(page, title)).toBeVisible();
  await expect(cards).toHaveCount(1);

  await page.getByRole('button', { name: 'Clear search' }).click();
  await expect(cards).toHaveCount(SAMPLE_TITLES.length + 1);

  await search.fill('e2e-golden');
  await expect(recipeCardTitle(page, title)).toBeVisible();
  await expect(cards).toHaveCount(1);

  // A sample's tag finds the sample, not this recipe: the match is on the tag, not on anything.
  await search.fill('mocktail');
  await expect(recipeCardTitle(page, 'Citrus Hibiscus Iced Spritz')).toBeVisible();
  await expect(cards).toHaveCount(1);
});

test('a deleted recipe is gone after a reload', async ({ page, api }) => {
  const title = 'E2E Burnt Pancakes';
  const { id } = await createThroughApi(api, title);
  await signIn(page);

  const dialog = await openRecipe(page, title);
  await dialog.getByRole('button', { name: 'Delete Recipe' }).click();
  await dialog.getByRole('button', { name: 'Confirm Delete' }).click();

  await expect(dialog).toBeHidden();
  await expect(recipeCardTitle(page, title)).toHaveCount(0);

  await page.reload();
  await expect(recipeCardTitle(page, SAMPLE_TITLES[0])).toBeVisible();
  await expect(recipeCardTitle(page, title)).toHaveCount(0);
  expect((await listRecipes(api)).some((r) => r.id === id)).toBe(false);
});

test('importing a JSON file of two recipes adds both', async ({ page, api }) => {
  const titles = ['E2E Imported Flatbread', 'E2E Imported Chutney'];
  const file = JSON.stringify({ recipes: titles.map((t) => recipeBody(t, ['e2e-import'])) });
  await signIn(page);

  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Import recipes' }).click();
  await (await chooser).setFiles({
    name: 'recipes.json',
    mimeType: 'application/json',
    buffer: Buffer.from(file, 'utf8'),
  });

  await expect(page.getByRole('status').filter({ hasText: 'Imported 2 recipes' })).toBeVisible();
  for (const title of titles) {
    await expect(recipeCardTitle(page, title)).toBeVisible();
  }

  await page.reload();
  for (const title of titles) {
    await expect(recipeCardTitle(page, title)).toBeVisible();
  }
  await expect(recipeList(page).getByRole('article')).toHaveCount(SAMPLE_TITLES.length + 2);
  expect((await listRecipes(api)).filter((r) => titles.includes(r.title))).toHaveLength(2);
});

test('restoring the samples brings back a deleted sample', async ({ page }) => {
  const sample = 'Citrus Hibiscus Iced Spritz';
  await signIn(page);

  const dialog = await openRecipe(page, sample);
  await dialog.getByRole('button', { name: 'Delete Recipe' }).click();
  await dialog.getByRole('button', { name: 'Confirm Delete' }).click();
  await expect(recipeCardTitle(page, sample)).toHaveCount(0);

  await page.getByRole('button', { name: 'Restore sample recipes' }).click();
  const restore = page.getByRole('dialog', { name: 'Restore sample recipes' });
  await restore.getByRole('button', { name: 'Add back missing samples' }).click();

  await expect(restore).toBeHidden();
  await expect(page.getByRole('status').filter({ hasText: 'Restored 1 sample recipe' })).toBeVisible();
  await expect(recipeCardTitle(page, sample)).toBeVisible();

  await page.reload();
  await expect(recipeCardTitle(page, sample)).toBeVisible();
  await expect(recipeList(page).getByRole('article')).toHaveCount(SAMPLE_TITLES.length);
});

// The web app sends If-Match with every edit, so a save from a tab that opened the recipe before
// another tab saved it is refused (412) and the user chooses, instead of silently overwriting.
test('a save from a stale page does not silently overwrite a newer edit', async ({ context, api }) => {
  const title = 'E2E Shared Stew';
  const { id } = await createThroughApi(api, title);

  // Two tabs of one browser (each signs in: the preview sign-in is per tab), both showing the
  // recipe before either edits it. Playwright closes the context, and both tabs, after the test.
  const pageA = await context.newPage();
  const pageB = await context.newPage();
  await signIn(pageA, 'Tab A');
  await signIn(pageB, 'Tab B');

  const formFor = async (page: Page) => {
    const dialog = await openRecipe(page, title);
    await dialog.getByRole('button', { name: 'Edit Recipe', exact: true }).click();
    return page.getByRole('dialog', { name: 'Edit Recipe' });
  };
  const formA = await formFor(pageA);
  const formB = await formFor(pageB);

  await formA.getByLabel('Title *').fill('E2E Stew from A');
  await formA.getByRole('button', { name: 'Save Changes' }).click();
  await expect(formA).toBeHidden();

  await formB.getByLabel('Title *').fill('E2E Stew from B');
  await formB.getByRole('button', { name: 'Save Changes' }).click();

  // Page B is told about the newer edit instead of overwriting it.
  const conflict = pageB.getByRole('alertdialog', { name: 'Changed elsewhere' });
  await expect(conflict).toBeVisible();
  await expect(conflict.getByRole('button', { name: 'Keep my changes' })).toBeVisible();
  expect((await listRecipes(api)).find((r) => r.id === id)?.title).toBe('E2E Stew from A');

  // "Load their version" drops B's edits, closes the form and shows A's saved recipe; it saves
  // nothing itself.
  await conflict.getByRole('button', { name: 'Load their version' }).click();
  await expect(conflict).toBeHidden();
  await expect(formB).toBeHidden();
  await expect(pageB.getByRole('status').filter({ hasText: 'Loaded the latest version of this recipe.' })).toBeVisible();
  await expect(recipeCardTitle(pageB, 'E2E Stew from A')).toBeVisible();
  await expect(recipeCardTitle(pageB, 'E2E Stew from B')).toHaveCount(0);
  expect((await listRecipes(api)).find((r) => r.id === id)?.title).toBe('E2E Stew from A');

  // And it survives a reload: B's discarded edit was never saved.
  await pageB.reload();
  await expect(recipeCardTitle(pageB, 'E2E Stew from A')).toBeVisible();
  await expect(recipeCardTitle(pageB, 'E2E Stew from B')).toHaveCount(0);
});
