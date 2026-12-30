// The share menu of the user's own device (Web Share API). The app hands it plain text, or a recipe's
// link that the user made before: the user picks the app it goes to, and sends it there. The buttons say
// "Send", because "Share recipe" makes a public link (shareLink.ts).
import { isDomException, reportError } from './errors';

/** No title: an app that shows both would say the text's first line twice. */
type Sendable = { text: string } | { url: string };

async function openMenu(what: Sendable, notify: (message: string) => void): Promise<void> {
  try {
    await navigator.share(what);
  } catch (err) {
    // AbortError: the user closed the menu. InvalidStateError: a second press while it is open.
    // Neither is a failure to tell the user about.
    if (isDomException(err, 'AbortError', 'InvalidStateError')) return;
    reportError("Opening the device's share menu", err);
    notify('The share menu could not be opened.');
  }
}

/** False in a browser without the menu, and on a page without https. */
export const hasShareMenu = (): boolean => typeof navigator.share === 'function';

/**
 * Gives a text or a link to the share menu, and says when that could not be opened. Call it straight from a click,
 * or the browser refuses. Undefined where there is no menu: Send is then not offered.
 */
export function deviceSender(notify: (message: string) => void): ((what: Sendable) => void) | undefined {
  if (!hasShareMenu()) return undefined;
  return (what) => void openMenu(what, notify);
}
