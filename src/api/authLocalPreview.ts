// Local preview sign-in: used only when Entra External ID is not configured. The display name is
// kept in sessionStorage so a reload stays signed in; there is no token and no password.
import type { AuthSessionState, StorageMode } from '../types/recipe';
import { setCurrentSession } from './authSessionStore';
import type { BackendProbe } from './authBackendProbe';

const LOCAL_PREVIEW_KEY = 'recipe-vault.local-preview.v1';

function previewSession(displayName: string, storage: StorageMode, apiAvailable: boolean): AuthSessionState {
  return {
    userId: apiAvailable ? 'local-dev-user' : 'local-preview-user',
    email: 'local@recipevault.localhost',
    displayName,
    provider: 'local-preview',
    storage,
    tokenExpiresAt: null,
  };
}

/** The preview session saved by an earlier page load in this tab, or null (signed out). */
export function resumeLocalPreview(probe: BackendProbe): AuthSessionState | null {
  const raw = sessionStorage.getItem(LOCAL_PREVIEW_KEY);
  if (!raw) return null;
  let saved: { displayName?: string } | null = null;
  try {
    saved = JSON.parse(raw) as { displayName?: string } | null;
  } catch (err) {
    // JSON.parse throws SyntaxError on a corrupt saved preview session; it is treated like
    // a saved null below and dropped, which signs the preview user out, the safe outcome.
    // Anything else is a bug and is rethrown.
    if (!(err instanceof SyntaxError)) throw err;
  }
  if (saved !== null && typeof saved === 'object') {
    const session = previewSession(saved.displayName || 'Local Kitchen', probe.storage, probe.apiAvailable);
    setCurrentSession(session);
    return session;
  }
  sessionStorage.removeItem(LOCAL_PREVIEW_KEY);
  return null;
}

export function enterLocalPreview(displayName: string, storage: StorageMode): AuthSessionState {
  const cleanName = displayName.trim() || 'Local Kitchen';
  sessionStorage.setItem(LOCAL_PREVIEW_KEY, JSON.stringify({ displayName: cleanName }));
  const session = previewSession(cleanName, storage, storage !== 'browser-local');
  setCurrentSession(session);
  return session;
}

export function forgetLocalPreview(): void {
  sessionStorage.removeItem(LOCAL_PREVIEW_KEY);
}
