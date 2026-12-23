/** Changes are saved this long after the last one, so a burst of them is one request. */
export const SAVE_DELAY_MS = 1_000;
/** After a failed save, on top of the request's own retries (retryPolicy.ts): doubled up to the cap. */
export const RETRY_BASE_MS = 5_000;
export const RETRY_CAP_MS = 60_000;
/**
 * The longest wait taken from an answer: the API's daily limits end within a day. Without it a huge
 * Retry-After would overflow setTimeout, which then fires at once, over and over.
 */
export const MAX_REQUESTED_WAIT_MS = 24 * 60 * 60_000;

/** Resolves when `work` ends, or after `limitMs` when that is sooner. */
export async function waitAtMost(work: Promise<void>, limitMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, limitMs);
  });
  await Promise.race([work, limit]);
  clearTimeout(timer);
}

/** When the next save of a document is due: soon after a change, later after a failure. */
export class SaveTimer {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private waitingToRetry = false;
  private failures = 0;

  constructor(private readonly save: () => void) {}

  /** Starts the delay again. A wait after a failure is not cut short by more changes. */
  saveSoon(): void {
    if (!this.waitingToRetry) this.start(SAVE_DELAY_MS);
  }

  /** `requestedMs`: the wait the API asked for, honoured when it is longer than the app's own. */
  retryLater(requestedMs = 0): void {
    const own = Math.min(RETRY_CAP_MS, RETRY_BASE_MS * 2 ** this.failures);
    this.start(Math.max(own, Math.min(requestedMs, MAX_REQUESTED_WAIT_MS)));
    this.waitingToRetry = true;
    this.failures += 1;
  }

  stop(): void {
    clearTimeout(this.timer);
    this.waitingToRetry = false;
  }

  /**
   * After a success the next failure waits the shortest time again, and the next change is saved
   * soon even when a wait is still running.
   */
  forgetFailures(): void {
    this.failures = 0;
    this.waitingToRetry = false;
  }

  private start(delayMs: number): void {
    this.stop();
    this.timer = setTimeout(this.save, delayMs);
  }
}
