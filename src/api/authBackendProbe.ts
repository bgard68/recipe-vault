// Asks the API's health endpoint which storage it uses, to choose the storage mode at sign-in.
// No API at all means browser-preview mode; a signed-in user waits for a sleeping API instead.
import type { StorageMode } from '../types/recipe';
import { API_BASE_URL } from './apiBaseUrl';
import { API_PROBE_TIMEOUT_MS, waitForApi } from './apiWakeup';

export interface BackendProbe {
  apiAvailable: boolean;
  storage: StorageMode;
}

export async function probeBackendStorage(timeoutMs?: number): Promise<BackendProbe> {
  try {
    const res = await fetch(
      `${API_BASE_URL}/api/health`,
      timeoutMs === undefined ? undefined : { signal: AbortSignal.timeout(timeoutMs) }
    );
    if (!res.ok) return { apiAvailable: false, storage: 'browser-local' };
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('application/json')) {
      return { apiAvailable: false, storage: 'browser-local' };
    }
    const data = (await res.json()) as { storage: Exclude<StorageMode, 'browser-local'> };
    return { apiAvailable: true, storage: data.storage };
  } catch (err) {
    // fetch throws TypeError when the API is unreachable (offline, CORS, not deployed) and
    // res.json() SyntaxError on a non-JSON body. Both mean "no API": the app falls back to
    // browser-only preview storage by design, and the UI shows which storage is in use. With
    // a timeout, a check that runs too long rejects with a TimeoutError DOMException, which
    // means "not yet" and is retried by waitForApi.
    // Anything else is a bug and is rethrown.
    const timedOut = err instanceof DOMException && err.name === 'TimeoutError';
    if (!(err instanceof TypeError || err instanceof SyntaxError || timedOut)) throw err;
    return { apiAvailable: false, storage: 'browser-local' };
  }
}

/** Waits up to about 90 seconds for the API to wake up (see apiWakeup.ts). */
export function probeUntilAvailable(onWaiting?: () => void): Promise<BackendProbe> {
  return waitForApi({
    probe: () => probeBackendStorage(API_PROBE_TIMEOUT_MS),
    isAvailable: (probe) => probe.apiAvailable,
    onWaiting,
  });
}
