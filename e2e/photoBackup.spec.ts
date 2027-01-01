// A backup with the user's own picture, in the demo, end to end (see playwright.config.ts): into the
// app, out of it again as a file, and that file back in. The browser itself opens and shrinks the picture.
import type { Page } from '@playwright/test';
import { expect, recipeCardTitle } from './fixtures';
import { test } from './kitchenFixtures';
import { readDownload } from './downloads';
import { photoOnCard, pickBackup } from './photoSteps';
import { demoApiCalls, watch } from './traffic';
import { message, openRecipe } from './views';

const TITLE = 'E2E Photo Pie';
const WIDTH = 1200;

/** A JPEG that is wider than the app keeps, as base64. */
const wideJpeg = (page: Page) =>
  page.evaluate((width) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = 600;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser has no canvas.');
    context.fillStyle = '#c25934';
    context.fillRect(0, 0, width, 600);
    return canvas.toDataURL('image/jpeg', 0.5).split(',')[1];
  }, WIDTH);

interface Backup {
  version: number;
  recipes: Record<string, unknown>[];
  photos: { recipe: number; type: string; data: string }[];
}

/** The width of the picture on the recipe's card, once the browser shows it from this device. */
async function expectPhotoWidth(page: Page, width: number): Promise<void> {
  const image = photoOnCard(page, TITLE);
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(width);
}

test('a picture goes into the demo with a backup, out with the next one, and in again', async ({ page, microsoftSite }) => {
  const seen = watch(page.context());
  await page.goto(`${microsoftSite}/?demo`);
  await expect(page.getByText('Demo: saved only in this browser')).toBeVisible();

  const file = {
    version: 2,
    recipes: [{ title: TITLE, ingredients: [{ item: 'apples' }], steps: ['Bake.'] }],
    photos: [{ recipe: 0, type: 'image/jpeg', data: await wideJpeg(page) }],
  };
  await pickBackup(page, JSON.stringify(file));
  await expect(message(page, 'Imported 1 recipe. 1 photo added.')).toBeVisible();
  await expectPhotoWidth(page, 960);
  await page.reload();
  await expectPhotoWidth(page, 960);

  await page.getByRole('button', { name: 'Export recipes' }).click();
  const dialog = page.getByRole('dialog', { name: 'Your backup is ready' });
  await expect(dialog.getByRole('button', { name: 'Save file' })).toBeFocused();
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Save file' }).click();
  const saved = await readDownload(await download);
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: 'Export recipes' })).toBeFocused();

  const backup = JSON.parse(saved) as Backup;
  expect(backup.version).toBe(2);
  expect(backup.recipes.filter((recipe) => 'photo' in recipe)).toEqual([]);
  expect(backup.photos).toHaveLength(1);
  expect(backup.recipes[backup.photos[0].recipe].title).toBe(TITLE);
  expect(Buffer.from(backup.photos[0].data, 'base64').subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));

  const recipe = await openRecipe(page, TITLE);
  await recipe.getByRole('button', { name: 'Delete Recipe' }).click();
  await recipe.getByRole('button', { name: 'Confirm Delete' }).click();
  await expect(recipeCardTitle(page, TITLE)).toHaveCount(0);

  await pickBackup(page, saved);
  await page.getByRole('button', { name: 'Import 1 new recipe' }).click();
  await expect(message(page, 'were skipped. 1 photo added.')).toBeVisible();
  await expectPhotoWidth(page, 960);
  expect(await demoApiCalls(seen.requests, microsoftSite)).toEqual([]);
});

test('a picture in a file that is not one costs only itself, and closing the message gives the focus back', async ({
  page,
  microsoftSite,
}) => {
  await page.goto(`${microsoftSite}/?demo`);
  // Valid base64 of something that is no picture.
  const data = Buffer.from('<script>alert(1)</script>').toString('base64');
  await pickBackup(page, JSON.stringify({ recipes: [{ title: TITLE }], photos: [{ recipe: 0, type: 'image/jpeg', data }] }));

  const dialog = page.getByRole('dialog', { name: 'Some photos were not added' });
  await expect(dialog.getByText(`Imported 1 recipe. 1 photo was not added: "${TITLE}".`)).toBeVisible();
  // Trying the same picture again could not work.
  await expect(dialog.getByRole('button')).toHaveText(['Close']);
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(recipeCardTitle(page, TITLE)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Import recipes' })).toBeFocused();
});
