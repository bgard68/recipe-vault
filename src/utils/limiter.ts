/** Runs a task when one of the places is free. An aborted signal takes a waiting task out of the line. */
export type Limiter = <T>(task: () => Promise<T>, signal?: AbortSignal) => Promise<T>;

/** Lets at most `places` tasks run at the same time; the others wait, first come, first served. */
export function createLimiter(places: number): Limiter {
  let free = places;
  const waiting: (() => void)[] = [];

  /** Resolves once a place is this caller's, or rejects with the signal's reason. */
  const takePlace = (signal?: AbortSignal): Promise<void> => {
    if (free > 0) {
      free -= 1;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const start = () => {
        signal?.removeEventListener('abort', leave);
        resolve();
      };
      const leave = () => {
        waiting.splice(waiting.indexOf(start), 1);
        reject(signal?.reason);
      };
      waiting.push(start);
      signal?.addEventListener('abort', leave, { once: true });
    });
  };

  /** Gives the place to the next in line, or back. */
  const leavePlace = () => {
    const next = waiting.shift();
    if (next) next();
    else free += 1;
  };

  return async (task, signal) => {
    signal?.throwIfAborted();
    await takePlace(signal);
    try {
      signal?.throwIfAborted();
      return await task();
    } finally {
      leavePlace();
    }
  };
}
