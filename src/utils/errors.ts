// Shared error helpers for the frontend. Nothing here sends data anywhere: reportError only
// writes to the browser console, where a developer reproducing a problem will look.

/** The error's own message when it is an Error, otherwise the caller's fallback text. */
export function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

/**
 * Logs an error that is about to be shown to the user, with the action that failed, so the
 * stack trace survives even though the UI shows only the message.
 */
export function reportError(context: string, err: unknown): void {
  console.error(`[recipe-vault] ${context}:`, err);
}

/** True when err is a DOMException whose name is one of the given names. */
export function isDomException(err: unknown, ...names: string[]): err is DOMException {
  return err instanceof DOMException && names.includes(err.name);
}
