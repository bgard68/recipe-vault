// Renewing the sign-in in a Microsoft window while requests wait for it, and the way out of that
// window. The page cannot see it being closed, and MSAL waits five minutes for it (see getMsal in
// entraClient.ts), so after a moment the user can open it again or go back. A window the browser blocked
// waits for a click in the same way. There is one renewal at a time, whatever asked for it: every
// request that needs it waits for the same answer.
import { AuthError, BrowserAuthErrorCodes, type AuthenticationResult } from '@azure/msal-browser';
import { reportError, SessionChangedError, SignInNotRenewedError } from '../utils/errors';

/** How long the window is given before the page offers a way out of it, as on the sign-in screen. */
const WAY_OUT_DELAY_MS = 5000;

/** A request this soon after an action comes from it. Below SAVE_DELAY_MS, after which the app saves by itself. */
const ASKED_WITHIN_MS = 500;

/**
 * 'idle': nothing waits. 'window': waiting for the Microsoft window. 'stalled': the same, for long
 * enough that the user may have closed it. 'restarting': a new window was just asked for. 'blocked':
 * the browser did not open the window, which it does only after a click. 'opening': that click was made.
 */
export type RenewalStep = 'idle' | 'window' | 'stalled' | 'restarting' | 'blocked' | 'opening';

interface RenewalWindow {
  /** Opens the window and waits for its answer. Must replace one that is still waited for. */
  open: () => Promise<AuthenticationResult>;
  /** Gets the answer of a window that was given up, which MSAL has stored by then. */
  discard: (late: AuthenticationResult) => Promise<void>;
}

interface Renewal extends RenewalWindow {
  answer: Promise<AuthenticationResult>;
  resolve: (result: AuthenticationResult) => void;
  reject: (err: unknown) => void;
  /** The number of the latest window: only its answer counts. */
  latest: number;
  timer: ReturnType<typeof setTimeout> | undefined;
}

let current: Renewal | null = null;
let step: RenewalStep = 'idle';
/** The user went back, and has not asked for anything since. */
let windowsHeldBack = false;
/** When the user last did something, by performance.now(). Only kept from `giveUpRenewal` on. */
let lastActionAt = -Infinity;
const listeners = new Set<() => void>();

export const getRenewalStep = (): RenewalStep => step;

/** Calls `listener` when the step changes. Returns the way to stop. */
export function subscribeToRenewal(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function show(next: RenewalStep): void {
  step = next;
  for (const listener of listeners) listener();
}

const isBlockedWindow = (err: unknown): boolean =>
  err instanceof AuthError && err.errorCode === BrowserAuthErrorCodes.popupWindowError;

/**
 * The answer of the Microsoft window. A blocked window does not end the wait. Rejects with MSAL's error
 * when the window fails otherwise, with a SignInNotRenewedError when the user goes back, and with a
 * SessionChangedError when the session ends.
 */
export function renewInWindow({ open, discard }: RenewalWindow): Promise<AuthenticationResult> {
  if (current) return current.answer;
  if (windowsHeldBack) return Promise.reject(new SignInNotRenewedError(false));
  let resolve!: Renewal['resolve'];
  let reject!: Renewal['reject'];
  const answer = new Promise<AuthenticationResult>((onResult, onError) => {
    resolve = onResult;
    reject = onError;
  });
  current = { open, discard, answer, resolve, reject, latest: 0, timer: undefined };
  openWindow(current, 'window');
  return answer;
}

function openWindow(renewal: Renewal, first: 'window' | 'restarting' | 'opening'): void {
  renewal.latest += 1;
  const mine = renewal.latest;
  // MSAL's own cancelling is not enough: see signInWithEntra in authEntra.ts.
  const counts = () => current === renewal && renewal.latest === mine;
  clearTimeout(renewal.timer);
  renewal.timer = setTimeout(() => show('stalled'), WAY_OUT_DELAY_MS);
  show(first);
  renewal
    .open()
    .then(
      async (result) => {
        if (!counts()) return await renewal.discard(result);
        finish();
        renewal.resolve(result);
      },
      (err: unknown) => {
        if (counts() && isBlockedWindow(err)) {
          clearTimeout(renewal.timer);
          show('blocked');
          return;
        }
        if (counts()) {
          finish();
          renewal.reject(err);
          return;
        }
        // MSAL's error for a window that was given up: cancelled by the next one, or never
        // finished. The user has moved on, so there is nobody to tell. Anything else is a bug.
        if (!(err instanceof AuthError)) throw err;
      }
    )
    // Nothing waits for a window that was given up, so the log is where this can go. Only the name:
    // the message may quote the account.
    .catch((err: unknown) => reportError('Close a given-up sign-in window', err instanceof Error ? err.name : typeof err));
}

/** Ends the wait. Whatever its window still answers is discarded. */
function finish(): void {
  clearTimeout(current?.timer);
  current = null;
  show('idle');
}

/** Opens the window, again or after it was blocked. Call it from a click, or the browser blocks it. */
export function openRenewalAgain(): void {
  if (!current) return;
  if (step === 'stalled') openWindow(current, 'restarting');
  if (step === 'blocked') openWindow(current, 'opening');
}

/**
 * Gives the renewal up: every request that waits for it fails, and is not sent. No window opens then for
 * what the app asks for by itself, or the dialog would keep coming back: reading the list again at once,
 * the meal plan each time the tab is shown, the shopping list's save a second after a tick. One opens
 * again once the user asks for something, or a renewal worked without a window.
 */
export function giveUpRenewal(): void {
  if (!current) return;
  const { reject } = current;
  windowsHeldBack = true;
  lastActionAt = -Infinity;
  finish();
  reject(new SignInNotRenewedError(false));
}

/** Ends what `giveUpRenewal` began: the next window is no surprise. */
export function allowRenewalWindows(): void {
  windowsHeldBack = false;
}

/** The user has just done something. The request that it starts, if any, comes right after. */
export function noteUserAction(): void {
  lastActionAt = performance.now();
}

/** Call it as a request starts: one that starts right after an action is what the user asked for. */
export function allowRenewalWindowsIfAsked(): void {
  if (performance.now() - lastActionAt < ASKED_WITHIN_MS) allowRenewalWindows();
}

/** The session ended: nothing may wait for its renewal or show it any more. */
export function endRenewal(): void {
  windowsHeldBack = false;
  if (!current) return;
  const { reject } = current;
  finish();
  reject(new SessionChangedError(false));
}
