// Reading a file that the browser has just saved.
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Download } from '@playwright/test';

const LONGEST_WAIT_MS = 5000;

/** The error Windows gives while another program still holds the file. */
const isHeld = (err: unknown) =>
  err instanceof Error && 'code' in err && (err.code === 'EPERM' || err.code === 'EBUSY');

/**
 * The text of a finished download. On Windows, opening it right away was refused now and then (EPERM), so
 * a file that is held is tried again for a moment. Any other error, or one that lasts, fails the test.
 */
export async function readDownload(download: Download): Promise<string> {
  const path = await download.path();
  const giveUpAt = Date.now() + LONGEST_WAIT_MS;
  for (;;) {
    try {
      return await readFile(path, 'utf8');
    } catch (err) {
      if (!isHeld(err) || Date.now() > giveUpAt) throw err;
      await sleep(100);
    }
  }
}
