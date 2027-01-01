// The user's own picture of a recipe, in the demo, end to end (see playwright.config.ts): picked as a file
// and pasted with the keyboard. The browser itself opens, turns and shrinks it.
import { crc32, deflateSync } from 'node:zlib';
import type { Locator, Page } from '@playwright/test';
import { expect, recipeCardTitle } from './fixtures';
import { test } from './kitchenFixtures';
import { pictureProblem } from '../test/support/pictureFile';
import { look, photoOnCard, pickFile } from './photoSteps';
import { demoApiCalls, watch } from './traffic';

const TITLE = 'E2E Photo Soup';

/** A picture of 1200 x 600, red on its left half and blue on its right one, as base64. */
const redAndBlue = (page: Page, type: string) =>
  page.evaluate((as) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1200;
    canvas.height = 600;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser has no canvas.');
    context.fillStyle = '#f00';
    context.fillRect(0, 0, 600, 600);
    context.fillStyle = '#00f';
    context.fillRect(600, 0, 600, 600);
    return canvas.toDataURL(as).split(',')[1];
  }, type);

/** Notes in the JPEG, as a phone does, that it is to be turned a quarter to the right. */
function heldUpright(jpeg: Buffer): Buffer {
  const tiff = [0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0];
  const exif = Buffer.from([0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff]);
  const header = Buffer.from([0xff, 0xe1, 0, exif.length + 2]);
  return Buffer.concat([jpeg.subarray(0, 2), header, exif, jpeg.subarray(2)]);
}

async function openDemo(page: Page, site: string): Promise<void> {
  await page.goto(`${site}/?demo`);
  await expect(page.getByText('Demo: saved only in this browser')).toBeVisible();
}

/** The new recipe form, with a title. */
async function newRecipe(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'New Recipe' }).click();
  const form = page.getByRole('dialog', { name: 'Add New Recipe' });
  await form.getByLabel('Title *').fill(TITLE);
  return form;
}

const cardPhoto = (page: Page) => photoOnCard(page, TITLE);

const UPRIGHT = { width: 480, height: 960, first: 'red', last: 'blue' };
const LYING = { width: 960, height: 480, first: 'red', last: 'blue' };

test('a picture picked from the phone is upright, stays with the recipe, and can be removed', async ({ page, microsoftSite }) => {
  const seen = watch(page.context());
  await openDemo(page, microsoftSite);
  const form = await newRecipe(page);

  const buffer = heldUpright(Buffer.from(await redAndBlue(page, 'image/jpeg'), 'base64'));
  const choose = form.getByRole('button', { name: 'Choose a photo' });
  await pickFile(page, choose, { name: 'IMG_0001.jpg', mimeType: 'image/jpeg', buffer });
  await expect(form.getByText('Photo added.')).toBeAttached();
  await expect(form.getByRole('button', { name: 'Change photo' })).toBeFocused();
  expect(await look(form.getByAltText('Your photo'))).toEqual(UPRIGHT);

  await form.getByRole('button', { name: 'Create Recipe' }).click();
  await expect(form).toBeHidden();
  expect(await look(cardPhoto(page))).toEqual(UPRIGHT);
  await page.reload();
  expect(await look(cardPhoto(page))).toEqual(UPRIGHT);

  await recipeCardTitle(page, TITLE).click();
  const opened = page.getByRole('dialog', { name: TITLE });
  expect(await look(opened.locator('img[src^="blob:"]'))).toEqual(UPRIGHT);
  await opened.getByRole('button', { name: 'Edit Recipe', exact: true }).click();
  const edit = page.getByRole('dialog', { name: 'Edit Recipe' });
  await edit.getByRole('button', { name: 'Remove photo' }).click();
  await expect(edit.getByRole('button', { name: 'Choose a photo' })).toBeFocused();
  await edit.getByRole('button', { name: 'Save Changes' }).click();
  await expect(edit).toBeHidden();
  await page.reload();
  await expect(recipeCardTitle(page, TITLE)).toBeVisible();
  await expect(cardPhoto(page)).toHaveCount(0);

  expect(await demoApiCalls(seen.requests, microsoftSite), 'the demo sends nothing').toEqual([]);
});

test('a copied picture is pasted with the keyboard while typing, and copied text is pasted as text', async ({
  page,
  context,
  microsoftSite,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: microsoftSite });
  await openDemo(page, microsoftSite);
  const form = await newRecipe(page);
  const notes = form.locator('textarea[name="notes"]');

  await page.evaluate(() => navigator.clipboard.writeText('Best with bread.'));
  await notes.click();
  await page.keyboard.press('ControlOrMeta+V');
  await expect(notes).toHaveValue('Best with bread.');
  await expect(form.getByRole('button', { name: 'Choose a photo' })).toBeAttached();

  const png = await redAndBlue(page, 'image/png');
  await page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) })]);
  }, png);
  await notes.click();
  await page.keyboard.press('ControlOrMeta+V');
  const preview = form.getByAltText('Your photo');
  await expect(preview).toBeInViewport();
  await expect(notes).toBeFocused();
  await expect(notes).toHaveValue('Best with bread.');
  expect(await look(preview)).toEqual(LYING);

  await form.getByRole('button', { name: 'Create Recipe' }).click();
  expect(await look(cardPhoto(page))).toEqual(LYING);
});

test('an SVG that calls itself a PNG is refused, and the form goes on without it', async ({ page, microsoftSite }) => {
  await openDemo(page, microsoftSite);
  const form = await newRecipe(page);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9" onload="document.title=\'run\'"/>';
  await form.locator('input[name="photoFile"]').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: Buffer.from(svg) });
  await expect(form.getByRole('alert')).toHaveText("That file isn't a picture we can use. Choose a JPG, PNG or WebP.");
  await expect(form.getByAltText('Your photo')).toHaveCount(0);
  await expect(page).not.toHaveTitle('run');
  await form.getByRole('button', { name: 'Create Recipe' }).click();
  await expect(recipeCardTitle(page, TITLE)).toBeVisible();
});

/** A PNG of one black pixel that says it has this many a side, with the check sums a real one has. */
function pngThatSays(side: number): Buffer {
  const part = (name: string, content: Buffer) => {
    const named = Buffer.concat([Buffer.from(name), content]);
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(content.length);
    sum.writeUInt32BE(crc32(named));
    return Buffer.concat([length, named, sum]);
  };
  const header = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 0, 0, 0, 0]);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  const start = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([start, part('IHDR', header), part('IDAT', deflateSync(Buffer.from([0, 0]))), part('IEND', Buffer.alloc(0))]);
}

const SCRIPT = "<script>document.title='run'</script>";

test('broken and hostile files that begin as a picture are refused, and the form goes on without them', async ({
  page,
  microsoftSite,
}) => {
  await openDemo(page, microsoftSite);
  const form = await newRecipe(page);
  const jpeg = Buffer.from(await redAndBlue(page, 'image/jpeg'), 'base64');
  const png = Buffer.from(await redAndBlue(page, 'image/png'), 'base64');
  const files: Record<string, Buffer> = {
    'a script behind the first bytes of a JPEG': Buffer.concat([jpeg.subarray(0, 4), Buffer.from(SCRIPT)]),
    'a script behind the first bytes of a WebP': Buffer.from(`RIFF\x40\0\0\0WEBP${SCRIPT}`, 'latin1'),
    'a JPEG cut off in its header': jpeg.subarray(0, 100),
    'a PNG cut off in its header': png.subarray(0, 20),
    'a PNG that says it has 100,000 pixels a side': pngThatSays(100_000),
  };
  for (const [what, buffer] of Object.entries(files)) {
    await test.step(what, async () => {
      // A good one first, so that the message is the one about this file.
      await form.locator('input[name="photoFile"]').setInputFiles({ name: 'good.png', mimeType: 'image/png', buffer: png });
      await expect(form.getByAltText('Your photo')).toBeVisible();
      await form.getByRole('button', { name: 'Remove photo' }).click();
      await expect(form.getByRole('alert')).toHaveCount(0);
      await form.locator('input[name="photoFile"]').setInputFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer });
      await expect(form.getByRole('alert')).toHaveText("We couldn't open this picture. Try another one.");
      await expect(form.getByAltText('Your photo')).toHaveCount(0);
    });
  }
  await expect(page).not.toHaveTitle('run');
  await form.getByRole('button', { name: 'Create Recipe' }).click();
  await expect(recipeCardTitle(page, TITLE)).toBeVisible();
  await expect(cardPhoto(page)).toHaveCount(0);
});

test('what is hidden in a good picture is not kept: only its pixels are', async ({ page, microsoftSite }) => {
  await openDemo(page, microsoftSite);
  const form = await newRecipe(page);
  const jpeg = Buffer.from(await redAndBlue(page, 'image/jpeg'), 'base64');
  const comment = Buffer.concat([Buffer.from([0xff, 0xfe, 0, SCRIPT.length + 2]), Buffer.from(SCRIPT)]);
  const hidden = heldUpright(Buffer.concat([jpeg.subarray(0, 2), comment, jpeg.subarray(2), Buffer.from(SCRIPT)]));
  expect(pictureProblem(hidden)).not.toBeNull();
  await form.locator('input[name="photoFile"]').setInputFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: hidden });
  expect(await look(form.getByAltText('Your photo'))).toEqual(UPRIGHT);
  await form.getByRole('button', { name: 'Create Recipe' }).click();
  expect(await look(cardPhoto(page))).toEqual(UPRIGHT);

  const kept = await page.evaluate(async (name) => {
    const cache = await caches.open(name);
    const answers = await Promise.all((await cache.keys()).map((key) => cache.match(key)));
    return await Promise.all(answers.map(async (answer) => Array.from(new Uint8Array((await answer?.arrayBuffer()) ?? []))));
  }, 'recipe-vault.local-photos.v1');
  expect(kept).toHaveLength(1);
  expect(pictureProblem(Buffer.from(kept[0]))).toBeNull();
  expect(Buffer.from(kept[0]).includes('script')).toBe(false);
  await expect(page).not.toHaveTitle('run');
});
