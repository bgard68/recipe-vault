import { useRef } from 'react';
import { keyForSubmission, type KeyedSubmission } from '../api/idempotencyKey';

/**
 * The idempotency key for saving a new recipe from the form. Pressing Save again with the same
 * input (after a 409 "still saving", a timeout or a network error) resends the same key, so the
 * server replays or finishes that one save instead of making a second recipe. Changed input gets
 * a new key; reset() starts over after a successful save.
 */
export function useSubmissionKey() {
  const last = useRef<KeyedSubmission | null>(null);

  /** The key for this input; call it only when a request is actually sent. */
  const keyFor = (input: unknown): string => {
    last.current = keyForSubmission(last.current, input);
    return last.current.key;
  };

  const reset = () => {
    last.current = null;
  };

  return { keyFor, reset };
}
