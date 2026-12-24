import { ChefHat, KeyRound, LogIn, ShieldCheck, User } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type { SignInActions } from '../hooks/useSession';
import '../signIn.css';
import type { AuthSessionState, StorageMode } from '../types/recipe';
import { isFocusLost } from '../utils/focus';
import { EntraSignIn } from './EntraSignIn';
import { LegalLinks } from './LegalLinks';
import { PasswordMaker } from './PasswordMaker';

/** What the app does. The last two are about an account, which local preview does not have. */
const BENEFITS = [
  { text: 'Save your recipes, or paste one in.' },
  { text: 'Plan your meals.' },
  { text: 'Build a shopping list.' },
  { text: 'Share a recipe with a link.', needsAccount: true },
  { text: 'Your recipes are private to your account unless you share one.', needsAccount: true },
];

interface AuthScreenProps {
  storageMode: StorageMode;
  alertMessage?: string | null;
  /** From useSession: the sign-in calls this screen makes. */
  signIn: SignInActions;
  onAuthenticated: (session: AuthSessionState) => void;
  /**
   * Set while this tab holds a sign-in that could not be resumed, which `alertMessage` explains. Only
   * these two are then offered: anything else would look as if nobody were signed in.
   */
  stillSignedIn?: { tryAgain: () => void; signOut: () => void } | null;
}

export function AuthScreen({
  storageMode,
  alertMessage,
  signIn,
  onAuthenticated,
  stillSignedIn,
}: AuthScreenProps) {
  const [name, setName] = useState('');
  const signInRef = useRef<HTMLButtonElement>(null);
  const isStillSignedIn = Boolean(stillSignedIn);
  const wasStillSignedIn = useRef(isStillSignedIn);

  // "Sign out" is gone once it was pressed, so focus goes to the button that took its place. Not when
  // the page opens on this screen: nothing had the focus then. A layout effect, so that the focus is
  // never lost in between.
  useLayoutEffect(() => {
    if (wasStillSignedIn.current && !isStillSignedIn && isFocusLost()) signInRef.current?.focus();
    wasStillSignedIn.current = isStillSignedIn;
  }, [isStillSignedIn]);

  const handleLocalPreview = (e: FormEvent) => {
    e.preventDefault();
    const session = signIn.enterLocalPreview(name, storageMode);
    onAuthenticated(session);
  };

  return (
    <div className="auth-page sign-in-page">
      <div className="auth-card sign-in-card">
        <div>
          <div className="auth-brand">
            <h1 className="auth-title">RecipeVault</h1>
            <div className="brand-mark large">
              <ChefHat size={30} aria-hidden="true" />
            </div>
          </div>
          <p className="sign-in-welcome">Welcome</p>
          <p className="auth-subtitle">Your private kitchen notebook</p>
        </div>

        {alertMessage && (
          <div className="alert-banner alert-danger" role="alert">
            <ShieldCheck size={18} />
            <span>{alertMessage}</span>
          </div>
        )}

        {stillSignedIn ? (
          // With a key, or React makes "Sign out" into "Try the demo", with the focus still on it.
          <div key="still-signed-in" className="auth-form">
            <button type="button" className="btn btn-primary auth-submit" onClick={stillSignedIn.tryAgain}>
              Try again
            </button>
            <button type="button" className="btn btn-secondary auth-submit" onClick={stillSignedIn.signOut}>
              Sign out
            </button>
          </div>
        ) : signIn.entraConfigured ? (
          <div className="auth-form">
            <EntraSignIn signIn={signIn} onAuthenticated={onAuthenticated} signInRef={signInRef} />
            <button type="button" className="btn btn-secondary auth-submit" onClick={signIn.openDemo}>
              Try the demo
            </button>
            <p className="muted-copy">No account needed. Demo recipes are saved only in this browser.</p>
            <PasswordMaker />
          </div>
        ) : (
          <>
            <div className="alert-banner alert-info">
              <KeyRound size={18} />
              <span>
                <strong>Entra External ID not configured yet.</strong> Set{' '}
                <code>VITE_ENTRA_CLIENT_ID</code> and <code>VITE_ENTRA_AUTHORITY</code> in{' '}
                <code>.env</code> to enable Microsoft sign-in, or explore locally below.
              </span>
            </div>

            <form className="auth-form" onSubmit={handleLocalPreview}>
              <label className="field">
                <span>Display Name (Local Preview)</span>
                <div className="input-with-icon">
                  <User size={16} />
                  <input
                    name="displayName"
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Chef Alex"
                  />
                </div>
              </label>

              <button type="submit" className="btn btn-primary auth-submit">
                <LogIn size={17} />
                Open Local Kitchen Preview
              </button>
            </form>
          </>
        )}

        {/* The role is for Safari, which takes a list without bullets for no list. */}
        <ul role="list" className="muted-copy sign-in-benefits">
          {BENEFITS.filter(({ needsAccount }) => signIn.entraConfigured || !needsAccount).map(({ text }) => (
            // The space keeps the sentences apart: they are laid out as one paragraph.
            <li key={text}>{text} </li>
          ))}
        </ul>

        <p className="muted-copy sign-in-legal">
          <LegalLinks />
        </p>
      </div>
    </div>
  );
}
