// Waiting for the API to wake up. On App Service F1 the API unloads when idle, and its first
// request after a quiet spell can take a minute or more while it starts (502/503/504 or a slow
// or failed fetch in the meantime). Kept free of MSAL and the DOM so it can be tested directly.

/** How long to keep trying before giving up: long enough for a cold start. */
export const API_WAKE_BUDGET_MS = 90_000;

/** The longest a single health check may take before it counts as "not yet". */
export const API_PROBE_TIMEOUT_MS = 30_000;

/** Pauses between checks: quick at first, then every 15 seconds until the budget runs out. */
export const API_WAKE_DELAYS_MS: readonly number[] = [2000, 4000, 8000, 15000];

export interface WaitForApiOptions<T> {
  /** One check; resolves to its result whether or not the API was available. */
  probe: () => Promise<T>;
  isAvailable: (result: T) => boolean;
  /** Called once, after the first check fails, so the page can say it is waking the API. */
  onWaiting?: () => void;
  budgetMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Checks until the API is available or the budget is spent, and returns the last result.
 * Time spent inside a check counts against the budget, so a slow check cannot stretch it.
 */
export async function waitForApi<T>(options: WaitForApiOptions<T>): Promise<T> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const deadline = now() + (options.budgetMs ?? API_WAKE_BUDGET_MS);

  let result = await options.probe();
  let attempt = 0;
  while (!options.isAvailable(result)) {
    if (attempt === 0) options.onWaiting?.();
    const remaining = deadline - now();
    if (remaining <= 0) break;
    const delay = API_WAKE_DELAYS_MS[Math.min(attempt, API_WAKE_DELAYS_MS.length - 1)];
    await sleep(Math.min(delay, remaining));
    attempt += 1;
    result = await options.probe();
  }
  return result;
}
