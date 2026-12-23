// Steps with the user's own picture of a recipe that more than one test file takes.
import type { Locator, Page } from '@playwright/test';
import { expect, recipeList } from './fixtures';

/** The user's own picture on a recipe's card. */
export const photoOnCard =(page: Page, title: string) =>
  recipeList(page)
    .getByRole('article')
    .filter({ has: page.getByRole('button', { name: title, exact: true }) })
    .locator('img[src^="blob:"]');

/**
 * What the picture is once the browser shows it: its size, and the colors of its first and last pixel.
 *
 * It waits for the picture to load, not for img.decode(): that can reject for a picture that is shown all
 * the same. drawImage() decodes it here and now. One that did not load has no size, and fails the test.
 */
export async function look(image: Locator) {
  await expect(image).toBeVisible();
  await expect(image).toHaveJSProperty('complete', true);
  return await image.evaluate((element) => {
    const img = element as HTMLImageElement;
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser has no canvas.');
    context.drawImage(img, 0, 0);
    // A JPEG does not keep a color exactly, but red stays red.
    const colorAt = (x: number, y: number) => {
      const [red, , blue] = context.getImageData(x, y, 1, 1).data;
      return red > 200 && blue < 50 ? 'red' : blue > 200 && red < 50 ? 'blue' : 'other';
    };
    const { width, height } = canvas;
    return { width, height, first: colorAt(5, 5), last: colorAt(width - 5, height - 5) };
  });
}

/** Picks a file with the button that opens the file dialog. */
export async function pickFile(
  page: Page,
  button: Locator,
  file: { name: string; mimeType: string; buffer: Buffer }
): Promise<void> {
  const chooser = page.waitForEvent('filechooser');
  await button.click();
  await (await chooser).setFiles(file);
}

export const pickBackup = (page: Page, text: string) =>
  pickFile(page, page.getByRole('button', { name: 'Import recipes' }), {
    name: 'backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(text, 'utf8'),
  });
