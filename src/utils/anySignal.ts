/**
 * A signal that aborts, with the same reason, as soon as one of `signals` does: AbortSignal.any,
 * or a replacement in the browsers that this app is built for but that lack it. The build's
 * target starts at Chrome 111, Firefox 114 and Safari 16.4 (Vite's default); AbortSignal.any came
 * with Chrome 116, Firefox 124 and Safari 17.4 (MDN).
 *
 * The replacement takes its listeners off every signal at the first abort, not before. So with an
 * AbortSignal.timeout among them, nothing stays on a long-lived signal for longer than that limit.
 */
export function anySignal(signals: readonly AbortSignal[]): AbortSignal {
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([...signals]);

  const controller = new AbortController();
  const aborted = signals.find((signal) => signal.aborted);
  if (aborted) {
    controller.abort(aborted.reason);
    return controller.signal;
  }
  const listeners = signals.map((signal) => ({ signal, onAbort: () => stop(signal) }));
  const stop = (first: AbortSignal) => {
    for (const { signal, onAbort } of listeners) signal.removeEventListener('abort', onAbort);
    controller.abort(first.reason);
  };
  for (const { signal, onAbort } of listeners) signal.addEventListener('abort', onAbort);
  return controller.signal;
}
