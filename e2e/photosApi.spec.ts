// The user's own picture of a recipe in an account, through the real UI and the real API (see
// playwright.config.ts): what the API is given and gives back, and what is left on the device.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { APIRequestContext, Locator, Page, Response } from '@playwright/test';
import { expect, listRecipes, recipeCardTitle, signIn, test } from './fixtures';
import { look, photoOnCard, pickBackup, pickFile } from './photoSteps';
import { message, openRecipe } from './views';

const TITLE = 'E2E Camera Pie';
/** Where the app keeps an account's pictures on the device (src/api/photoStore.ts). */
const DEVICE_CACHE = 'recipe-vault.photos.v1';

type Color = 'red' | 'blue';

/**
 * A picture as big as a camera's, of 4000 x 3000, with a corner of each color and noise between them:
 * noise hardly gets smaller, so it takes more than fewer pixels to fit it in 100,000 bytes.
 */
async function cameraPicture(page: Page, first: Color, last: Color): Promise<Buffer> {
  const base64 = await page.evaluate(
    ([from, to]) => {
      const drawing = (width: number, height: number) => {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('This browser has no canvas.');
        return { canvas, context };
      };
      const noise = drawing(1000, 750);
      const pixels = noise.context.createImageData(1000, 750);
      for (let i = 0; i < pixels.data.length; i += 1) pixels.data[i] = i % 4 === 3 ? 255 : Math.random() * 256;
      noise.context.putImageData(pixels, 0, 0);

      const { canvas, context } = drawing(4000, 3000);
      context.drawImage(noise.canvas, 0, 0, 4000, 3000);
      context.fillStyle = from === 'red' ? '#f00' : '#00f';
      context.fillRect(0, 0, 1000, 1000);
      context.fillStyle = to === 'red' ? '#f00' : '#00f';
      context.fillRect(3000, 2000, 1000, 1000);
      return canvas.toDataURL('image/jpeg', 0.9).split(',')[1];
    },
    [first, last]
  );
  const file = Buffer.from(base64, 'base64');
  expect(file.length, 'the test needs a big picture').toBeGreaterThan(2_000_000);
  return file;
}

async function choosePicture(page: Page, form: Locator, button: string, buffer: Buffer): Promise<void> {
  await pickFile(page, form.getByRole('button', { name: button }), { name: 'DSC_0001.jpg', mimeType: 'image/jpeg', buffer });
  await expect(form.getByText('Photo added.')).toBeAttached();
}

async function createWithPicture(page: Page, buffer: Buffer): Promise<void> {
  await page.getByRole('button', { name: 'New Recipe' }).click();
  const form = page.getByRole('dialog', { name: 'Add New Recipe' });
  await form.getByLabel('Title *').fill(TITLE);
  await choosePicture(page, form, 'Choose a photo', buffer);
  await form.getByRole('button', { name: 'Create Recipe' }).click();
  await expect(form).toBeHidden();
}

async function editRecipe(page: Page, change: (form: Locator) => Promise<void>): Promise<void> {
  const recipe = await openRecipe(page, TITLE);
  await recipe.getByRole('button', { name: 'Edit Recipe', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Edit Recipe' });
  await change(form);
  await form.getByRole('button', { name: 'Save Changes' }).click();
  await expect(form).toBeHidden();
}

interface Stored {
  id: string;
  photo: string;
  jpeg: Buffer;
}

/** The recipe's picture as the API has it, checked against what it may be. */
async function storedPicture(api: APIRequestContext): Promise<Stored> {
  const recipe = (await listRecipes(api)).find((r) => r.title === TITLE) as { id: string; photo?: string } | undefined;
  if (!recipe?.photo) throw new Error('The API has no such recipe with a picture.');
  const answer = await api.get(`/api/recipes/${recipe.id}/photo`);
  expect(answer.status()).toBe(200);
  expect(answer.headers()['content-type']).toBe('image/jpeg');
  const jpeg = await answer.body();
  expect(jpeg.length).toBeLessThanOrEqual(100_000);
  expect(jpeg.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
  expect(createHash('sha256').update(jpeg).digest('hex').slice(0, 16)).toBe(recipe.photo);
  return { id: recipe.id, photo: recipe.photo, jpeg };
}

/** The names of the pictures that are kept on the device. */
const onDevice = (page: Page) =>
  page.evaluate(async (name) => {
    const kept = await (await caches.open(name)).keys();
    return kept.map(({ url }) => url.slice(url.lastIndexOf('/') + 1));
  }, DEVICE_CACHE);

const isDownload = (id: string) => (res: Response) =>
  res.request().method() === 'GET' && new URL(res.url()).pathname === `/api/recipes/${id}/photo`;

/** Checks that the card shows a picture of a camera's shape that is small enough, with these corners. */
async function expectOnCard(page: Page, first: Color, last: Color): Promise<void> {
  const seen = await look(photoOnCard(page, TITLE));
  expect(seen).toMatchObject({ first, last });
  expect(seen.width).toBeLessThanOrEqual(960);
  expect(seen.width / seen.height).toBeCloseTo(4 / 3, 1);
}

test('a big picture is stored small, comes back from the API, and can be replaced and removed', async ({ page, api }) => {
  await signIn(page);
  await createWithPicture(page, await cameraPicture(page, 'red', 'blue'));
  await expectOnCard(page, 'red', 'blue');
  const first = await storedPicture(api);
  await expect.poll(() => onDevice(page)).toEqual([first.photo]);

  // The device has nothing any more, so what the reloaded page shows can only be the API's.
  await page.evaluate((name) => caches.delete(name), DEVICE_CACHE);
  const download = page.waitForResponse(isDownload(first.id));
  await page.reload();
  expect((await (await download).body()).equals(first.jpeg)).toBe(true);
  await expectOnCard(page, 'red', 'blue');
  await expect.poll(() => onDevice(page)).toEqual([first.photo]);

  await editRecipe(page, async (form) => {
    await choosePicture(page, form, 'Change photo', await cameraPicture(page, 'blue', 'red'));
  });
  await expectOnCard(page, 'blue', 'red');
  const second = await storedPicture(api);
  expect([second.id, second.photo === first.photo]).toEqual([first.id, false]);
  await expect.poll(() => onDevice(page), 'the old picture leaves the device').toEqual([second.photo]);

  // From here the page needs no download: the picture is on the device.
  const downloads: Response[] = [];
  page.on('response', (res) => {
    if (isDownload(first.id)(res)) downloads.push(res);
  });
  await page.reload();
  await expectOnCard(page, 'blue', 'red');
  expect(downloads).toHaveLength(0);

  await editRecipe(page, (form) => form.getByRole('button', { name: 'Remove photo' }).click());
  await expect(photoOnCard(page, TITLE)).toHaveCount(0);
  expect(await onDevice(page)).toEqual([]);
  expect((await api.get(`/api/recipes/${first.id}/photo`)).status()).toBe(404);
  await page.reload();
  await expect(recipeCardTitle(page, TITLE)).toBeVisible();
  await expect(photoOnCard(page, TITLE)).toHaveCount(0);
});

test('a backup brings the picture back after its recipe was deleted', async ({ page, api }) => {
  await signIn(page);
  await createWithPicture(page, await cameraPicture(page, 'red', 'blue'));
  await expectOnCard(page, 'red', 'blue');
  const before = await storedPicture(api);

  await page.getByRole('button', { name: 'Export recipes' }).click();
  const dialog = page.getByRole('dialog', { name: 'Your backup is ready' });
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Save file' }).click();
  const backup = await readFile(await (await download).path(), 'utf8');

  const recipe = await openRecipe(page, TITLE);
  await recipe.getByRole('button', { name: 'Delete Recipe' }).click();
  await recipe.getByRole('button', { name: 'Confirm Delete' }).click();
  await expect(recipeCardTitle(page, TITLE)).toHaveCount(0);
  await expect.poll(() => onDevice(page), 'the picture leaves the device with its recipe').toEqual([]);
  expect((await api.get(`/api/recipes/${before.id}/photo`)).status()).toBe(404);

  await pickBackup(page, backup);
  await page.getByRole('button', { name: 'Import 1 new recipe' }).click();
  await expect(message(page, '1 photo added.')).toBeVisible();
  await expectOnCard(page, 'red', 'blue');
  const after = await storedPicture(api);
  expect(after.id).not.toBe(before.id);
  await page.reload();
  await expectOnCard(page, 'red', 'blue');
});
