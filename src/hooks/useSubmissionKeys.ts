import { useRef } from 'react';
import { newIdempotencyKey, stableStringify } from '../api/idempotencyKey';

/**
 * Idempotency keys for actions that can have several submissions unfinished at once: an import's
 * chunks, and duplicates of different recipes. As useSubmissionKey does for the recipe form, the
 * same submission keeps its key until it is known to be saved, so trying again after a timeout,
 * a dropped connection or a 409 cannot save it twice.
 *
 * `slot` says which submission it is (a chunk's place in the file, the recipe being copied), so
 * two submissions with the same content in different slots are both saved.
 */
export function useSubmissionKeys() {
  const keys = useRef(new Map<string, string>());

  /** The key for this submission; call it only when a request is actually sent. */
  const keyFor = (slot: string, input: unknown): string => {
    const submission = stableStringify([slot, input]);
    const known = keys.current.get(submission);
    if (known) return known;
    const key = newIdempotencyKey();
    keys.current.set(submission, key);
    return key;
  };

  /** Saved: submitting the same content again is a new action and gets a new key. */
  const forget = (slot: string, input: unknown) => {
    keys.current.delete(stableStringify([slot, input]));
  };

  /** Forgets every key, as after all recipes were deleted. */
  const reset = () => {
    keys.current.clear();
  };

  return { keyFor, forget, reset };
}
