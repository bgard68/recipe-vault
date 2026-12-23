import { useSyncExternalStore } from 'react';
import {
  allowRenewalWindows,
  getRenewalStep,
  giveUpRenewal,
  openRenewalAgain,
  subscribeToRenewal,
} from '../api/authRenewal';

const USER_ACTIONS = ['pointerdown', 'keydown', 'click'] as const;

/** Lets a Microsoft window open again from the user's next action on, and not before it. */
function allowWindowsOnNextAction(): void {
  // The capture phase, so that this runs before what the action itself does. The action that gave
  // the renewal up has passed that phase already.
  const allow = () => {
    for (const name of USER_ACTIONS) window.removeEventListener(name, allow, true);
    allowRenewalWindows();
  };
  for (const name of USER_ACTIONS) window.addEventListener(name, allow, true);
}

function goBack(): void {
  giveUpRenewal();
  allowWindowsOnNextAction();
}

/** The Microsoft window that renews the sign-in, once it has taken long enough to need a way out. */
export function useRenewSignIn() {
  const step = useSyncExternalStore(subscribeToRenewal, getRenewalStep);
  return {
    stalled: step === 'stalled',
    restarting: step === 'restarting',
    openAgain: openRenewalAgain,
    goBack,
  };
}
