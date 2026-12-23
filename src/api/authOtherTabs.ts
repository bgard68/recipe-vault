// Signing out in one tab also ends the same sign-in in its duplicates. Duplicating a tab copies its
// sessionStorage, tokens included, and the copy knows nothing of the original. The message between
// them is the sign-in's random id and nothing else, so a tab where somebody signed in separately,
// with the same account or another, is left alone.
import { storedSignInId } from './authStoredSignIn';

const CHANNEL_NAME = 'recipe-vault.sign-out';

/** Tells the other tabs of this browser that the sign-in with this id has ended. */
export function announceSignOut(signInId: string | null): void {
  if (signInId === null) return;
  const channel = new BroadcastChannel(CHANNEL_NAME);
  channel.postMessage(signInId);
  channel.close();
}

/** Calls `onSignedOut` when another tab ends the sign-in stored in this one. Returns the way to stop. */
export function listenForSignOut(onSignedOut: () => void): () => void {
  const channel = new BroadcastChannel(CHANNEL_NAME);
  channel.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (typeof data === 'string' && data === storedSignInId()) onSignedOut();
  };
  return () => channel.close();
}
