// Idempotency keys for POSTs that create data (a new recipe, a duplicate, an import). One key is
// made when the user's action starts and sent, unchanged, with every attempt of that action:
// retries inside fetchWithRetry and the resend after a 401 token refresh. The server records the
// key and, for a repeat, returns the recipes it saved as they are now, so a retried create saves
// once. A new click is a new action and gets a new key, except that a submission not yet known to
// be saved keeps its key while its content is unchanged: the recipe form's (keyForSubmission), and
// each duplicate's and each import chunk's (useSubmissionKeys). Browser-only mode sends no request
// and makes no key.

/** The keys the API accepts: 16 to 64 letters, digits, '-' or '_'. */
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

/** Sources of randomness; production uses the Web Crypto globals, tests replace them. */
export interface KeySources {
  randomUUID?: () => string;
  /** Fills the array in place, as crypto.getRandomValues does. */
  getRandomValues?: (bytes: Uint8Array<ArrayBuffer>) => void;
}

function defaultSources(): KeySources {
  if (typeof crypto === 'undefined') return {};
  return {
    // randomUUID exists only in secure contexts (https, localhost); getRandomValues exists in
    // every context, so it is the fallback.
    randomUUID: typeof crypto.randomUUID === 'function' ? () => crypto.randomUUID() : undefined,
    getRandomValues:
      typeof crypto.getRandomValues === 'function'
        ? (b: Uint8Array<ArrayBuffer>) => {
            crypto.getRandomValues(b);
          }
        : undefined,
  };
}

/**
 * JSON with object keys sorted at every level, so two inputs with the same content give the
 * same string whatever order their properties were set in.
 */
export function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    typeof v === 'object' && v !== null && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v
  );
}

/** The key last used for a form's submission, and the input it was used for. */
export interface KeyedSubmission {
  fingerprint: string;
  key: string;
}

/**
 * The key for submitting `input`. The same input as last time keeps the last key, so pressing
 * Save again after a timeout or a 409 repeats the same action and the server cannot save it
 * twice. Changed input is a new action and gets a new key.
 */
export function keyForSubmission(
  previous: KeyedSubmission | null,
  input: unknown,
  makeKey: () => string = newIdempotencyKey
): KeyedSubmission {
  const fingerprint = stableStringify(input);
  if (previous && previous.fingerprint === fingerprint) return previous;
  return { fingerprint, key: makeKey() };
}

/**
 * A new random key that matches IDEMPOTENCY_KEY_PATTERN. Throws when no cryptographic random
 * source exists: Math.random keys could collide, and a collision would replay another
 * request's response.
 */
export function newIdempotencyKey(sources: KeySources = defaultSources()): string {
  let key: string;
  if (sources.randomUUID) {
    key = sources.randomUUID();
  } else if (sources.getRandomValues) {
    const bytes = new Uint8Array(16);
    sources.getRandomValues(bytes);
    key = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  } else {
    throw new Error('No cryptographic random source for an idempotency key');
  }
  if (!IDEMPOTENCY_KEY_PATTERN.test(key)) {
    throw new Error('Generated idempotency key does not match the accepted format');
  }
  return key;
}
