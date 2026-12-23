import { LogIn } from 'lucide-react';
import { useEffect, type RefObject } from 'react';
import { useEntraSignIn, type SignInStep } from '../hooks/useEntraSignIn';
import type { SignInActions } from '../hooks/useSession';
import '../signIn.css';
import type { AuthSessionState } from '../types/recipe';
import { isFocusLost } from '../utils/focus';
import { ignoreHeldEnter } from '../utils/ignoreHeldEnter';

interface EntraSignInProps {
  signIn: SignInActions;
  onAuthenticated: (session: AuthSessionState) => void;
  /** The sign-in button, which the screen around it focuses too. */
  signInRef: RefObject<HTMLButtonElement | null>;
}

const STATUS: Partial<Record<SignInStep, string>> = {
  stalled: 'Finish signing in in the Microsoft window. If you closed it or cannot find it, start again.',
  restarting: 'Opening a new Microsoft window. Use that one, and close the earlier one if it is still open.',
  waking:
    'The recipe service sleeps when nobody is using it. Waking it can take up to a minute and a half.',
};

/** The sign-in button, what is happening, and the way out of a Microsoft window that was closed. */
export function EntraSignIn({ signIn, onAuthenticated, signInRef }: EntraSignInProps) {
  const { step, error, start, startAgain } = useEntraSignIn(signIn, onAuthenticated);

  // The button that was pressed is gone or was disabled meanwhile; this one is what to press next.
  useEffect(() => {
    if (error && isFocusLost()) signInRef.current?.focus();
  }, [error, signInRef]);

  return (
    <>
      {error && (
        <div className="form-error" role="alert">
          {error}
        </div>
      )}
      <button
        ref={signInRef}
        type="button"
        className="btn btn-primary auth-submit"
        onClick={start}
        // "Sign out" hands the focus here: Enter held on it must not sign in again.
        onKeyDown={ignoreHeldEnter}
        disabled={step !== 'idle'}
      >
        <LogIn size={17} aria-hidden="true" />
        {step === 'waking' ? 'Waking the service…' : step === 'idle' ? 'Sign In / Create Account' : 'Signing in…'}
      </button>
      {/* Always in the page, or a screen reader may miss its text. */}
      <p className="muted-copy sign-in-status" role="status">
        {STATUS[step] ?? ''}
      </p>
      {(step === 'stalled' || step === 'restarting') && (
        <button
          type="button"
          className="btn btn-secondary auth-submit"
          // Not disabled, which would drop the focus.
          aria-disabled={step === 'restarting'}
          onClick={startAgain}
        >
          Start again
        </button>
      )}
      <p className="muted-copy sign-in-note">
        Microsoft handles the sign-in. RecipeVault never sees your password.
      </p>
    </>
  );
}
