import { useSyncExternalStore } from 'react';
import {
  allowRenewalWindows,
  getRenewalStep,
  giveUpRenewal,
  noteUserAction,
  openRenewalAgain,
  subscribeToRenewal,
} from '../api/authRenewal';

/**
 * What the app's requests start from. A key press on a button or in a form gives one of these too; other
 * keys are typing, which the shopping list's own save must not be taken for.
 */
const USER_ACTIONS = ['click', 'submit'] as const;

/** A chosen file is an import, which asks for its token only once the file is read, however long that takes. */
function onChange(e: Event): void {
  if (e.target instanceof HTMLInputElement && e.target.type === 'file') allowRenewalWindows();
}

function goBack(): void {
  giveUpRenewal();
  // The capture phase, so that these run before what the action itself does. The action that gave the
  // renewal up has passed that phase already. They stay; adding them again changes nothing.
  for (const name of USER_ACTIONS) window.addEventListener(name, noteUserAction, true);
  window.addEventListener('change', onChange, true);
}

/**
 * The Microsoft window that renews the sign-in, once it needs the user: it has taken long enough to need
 * a way out, or the browser blocked it. `step` is null until then.
 */
export function useRenewSignIn() {
  const step = useSyncExternalStore(subscribeToRenewal, getRenewalStep);
  return {
    step: step === 'idle' || step === 'window' ? null : step,
    openAgain: openRenewalAgain,
    goBack,
  };
}
