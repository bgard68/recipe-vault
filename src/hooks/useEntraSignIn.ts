import { useEffect, useRef, useState } from 'react';
import type { AuthSessionState } from '../types/recipe';
import { errorMessage, reportError } from '../utils/errors';
import type { SignInActions } from './useSession';

/** How long the Microsoft window is given to open before the page offers a way out of it. */
const START_AGAIN_DELAY_MS = 5000;

/**
 * Why the Microsoft window failed, or null for one of the app's own errors, which say it themselves.
 * Microsoft's library gives its errors a code; their message is only a link to its documentation.
 */
function microsoftProblem(err: unknown): string | null {
  if (!(err instanceof Error) || !('errorCode' in err)) return null;
  return err.errorCode === 'popup_window_error' || err.errorCode === 'empty_window_error'
    ? 'Your browser did not open the Microsoft window. Allow pop-ups for this site, then press Sign In / Create Account again.'
    : 'The Microsoft sign-in did not work. Please try again.';
}

/**
 * 'idle': nobody is signing in. 'window': waiting for the Microsoft window. 'stalled': the same,
 * for long enough that the user may have closed it. 'restarting': a new window was just asked for,
 * so another press must not open one more. 'checking': Microsoft answered, and the recipe service
 * is being asked. 'waking': the recipe service is starting.
 */
export type SignInStep = 'idle' | 'window' | 'stalled' | 'restarting' | 'checking' | 'waking';

/**
 * Signing in with the Microsoft window. The page cannot see that window being closed, and Microsoft's
 * library waits five minutes for it, so after a moment the user can start again. Only the latest
 * sign-in changes anything here; signInWithEntra makes sure that only it can sign anybody in.
 */
export function useEntraSignIn(signIn: SignInActions, onAuthenticated: (session: AuthSessionState) => void) {
  const [step, setStep] = useState<SignInStep>('idle');
  const [error, setError] = useState('');
  const latest = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const run = async (first: 'window' | 'restarting') => {
    latest.current += 1;
    const attempt = latest.current;
    const isLatest = () => attempt === latest.current;
    /** Ends the wait for the window. Does nothing for a sign-in that was replaced. */
    const moveTo = (next: SignInStep) => {
      if (!isLatest()) return;
      clearTimeout(timer.current);
      setStep(next);
    };

    setError('');
    moveTo(first);
    timer.current = setTimeout(() => setStep('stalled'), START_AGAIN_DELAY_MS);
    try {
      // The pop-up keeps this page loaded, so the session comes straight back here.
      const session = await signIn.signInWithEntra(
        () => moveTo('waking'),
        () => moveTo('checking')
      );
      if (!isLatest()) return;
      clearTimeout(timer.current);
      onAuthenticated(session);
    } catch (err) {
      // A replaced sign-in always ends here. The user asked for that, and the screen is about the
      // new one.
      if (!isLatest()) return;
      moveTo('idle');
      reportError('Open Microsoft Entra sign-in', err);
      setError(
        signIn.isSignInTimedOut(err)
          ? 'Sign-in did not finish in time, or its window was closed. Press Sign In / Create Account to try again.'
          : (microsoftProblem(err) ?? errorMessage(err, 'Could not open the Microsoft sign-in window.'))
      );
    }
  };

  return {
    step,
    error,
    start: () => void run('window'),
    startAgain: () => {
      if (step === 'stalled') void run('restarting');
    },
  };
}
