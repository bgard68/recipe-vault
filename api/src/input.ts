import type { HttpRequest } from '@azure/functions';

/** Largest body accepted for one recipe (create/update). Real recipes are a few KB. */
export const MAX_RECIPE_BODY_BYTES = 64 * 1024;
/** Largest body accepted for an import (up to 100 recipes). */
export const MAX_IMPORT_BODY_BYTES = 1024 * 1024;
/** Longest URL accepted for imageUrl/sourceUrl. */
export const MAX_URL_LENGTH = 2048;

/** A problem with the caller's input: the handler answers it with `status` and `message`. */
export class InputError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 413 = 400
  ) {
    super(message);
    this.name = 'InputError';
  }
}

/**
 * Reads and parses a JSON request body, refusing it once it passes `maxBytes`. The body is
 * read as a stream and reading stops at the limit, so an oversized request is never buffered
 * or parsed in full; a Content-Length over the limit is refused before reading anything.
 * Throws InputError (413 too large, 400 empty or malformed); anything else is unexpected.
 */
export async function readJsonBody(request: HttpRequest, maxBytes: number): Promise<unknown> {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new InputError(`Request body is larger than ${maxBytes} bytes.`, 413);
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  if (request.body) {
    const reader = request.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value as Uint8Array;
      total += chunk.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new InputError(`Request body is larger than ${maxBytes} bytes.`, 413);
      }
      chunks.push(chunk);
    }
  }

  const text = Buffer.concat(chunks, total).toString('utf8');
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    // JSON.parse throws SyntaxError for an empty or malformed body: the caller's mistake.
    // Anything else is unexpected and is rethrown for withErrorHandling.
    if (error instanceof SyntaxError) throw new InputError('Invalid JSON body.');
    throw error;
  }
}

/**
 * Validates an optional link field. Not a string: keep `existing` (field not sent). Empty:
 * cleared. Otherwise it must be an absolute http(s) URL of at most MAX_URL_LENGTH characters,
 * or InputError is thrown: the API refuses javascript:, data: and other schemes instead of
 * storing them for some client to render.
 */
export function parseOptionalUrl(
  value: unknown,
  field: string,
  existing?: string
): string | undefined {
  if (typeof value !== 'string') return existing;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > MAX_URL_LENGTH) {
    throw new InputError(`${field} must be at most ${MAX_URL_LENGTH} characters.`);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (error) {
    // new URL throws TypeError for a string that is not an absolute URL; that is the
    // caller's mistake. Anything else is unexpected and rethrown.
    if (error instanceof TypeError) throw new InputError(`${field} must be an http(s) URL.`);
    throw error;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new InputError(`${field} must be an http(s) URL.`);
  }
  return parsed.toString();
}
