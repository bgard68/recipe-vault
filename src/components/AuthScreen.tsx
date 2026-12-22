import { ChefHat, KeyRound, LogIn, ShieldCheck, User } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { SignInActions } from '../hooks/useSession';
import type { AuthSessionState, StorageMode } from '../types/recipe';
import { errorMessage, reportError } from '../utils/errors';
import { LegalLinks } from './LegalLinks';

interface AuthScreenProps {
  storageMode: StorageMode;
  alertMessage?: string | null;
  /** From useSession: the sign-in calls this screen makes. */
  signIn: SignInActions;
  onAuthenticated: (session: AuthSessionState) => void;
}

export function AuthScreen({
  storageMode,
  alertMessage,
  signIn,
  onAuthenticated,
}: AuthScreenProps) {
  const [name, setName] = useState('');
  const [loading, setLoading] = useState(false);
  const [waking, setWaking] = useState(false);
  const [error, setError] = useState('');

  const handleEntraSignIn = async () => {
    setError('');
    setLoading(true);
    setWaking(false);
    try {
      // The pop-up keeps this page loaded, so the session comes straight back here.
      const session = await signIn.signInWithEntra(() => setWaking(true));
      onAuthenticated(session);
    } catch (err) {
      setWaking(false);
      reportError('Open Microsoft Entra sign-in', err);
      setError(
        signIn.isSignInTimedOut(err)
          ? 'Sign-in did not finish in time, or its window was closed. Click Sign In to try again.'
          : errorMessage(err, 'Could not open Microsoft Entra sign-in.')
      );
      setLoading(false);
    }
  };

  const handleLocalPreview = (e: FormEvent) => {
    e.preventDefault();
    const session = signIn.enterLocalPreview(name, storageMode);
    onAuthenticated(session);
  };

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="auth-brand">
          <div className="brand-mark large">
            <ChefHat size={26} />
          </div>
          <div>
            <h1 className="auth-title">RecipeVault</h1>
            <p className="auth-subtitle">Your private kitchen notebook</p>
          </div>
        </div>

        {alertMessage && (
          <div className="alert-banner alert-danger" role="alert">
            <ShieldCheck size={18} />
            <span>{alertMessage}</span>
          </div>
        )}

        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}

        {signIn.entraConfigured ? (
          <div className="auth-form">
            <button
              type="button"
              className="btn btn-primary auth-submit"
              onClick={() => void handleEntraSignIn()}
              disabled={loading}
            >
              <LogIn size={17} />
              {waking ? 'Waking the service…' : loading ? 'Signing in…' : 'Sign In / Create Account'}
            </button>
            {waking && (
              <p className="muted-copy" role="status" style={{ textAlign: 'center' }}>
                The recipe service sleeps when nobody is using it. Waking it can take up to a
                minute and a half.
              </p>
            )}
            <p className="muted-copy" style={{ textAlign: 'center' }}>
              Protected by <strong>Microsoft Entra External ID</strong> (email passcode,
              password, or social sign-in).
            </p>
            <button type="button" className="btn btn-secondary auth-submit" onClick={signIn.openDemo}>
              Try the demo
            </button>
            <p className="muted-copy" style={{ textAlign: 'center' }}>
              No account needed. Demo recipes are saved only in this browser.
            </p>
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

        <div className="auth-security-notes">
          <div className="sec-point">
            <ShieldCheck size={15} />
            <span>Zero passwords stored in your Cosmos DB database</span>
          </div>
          <div className="sec-point">
            <ShieldCheck size={15} />
            <span>Auto-rotated OIDC signing keys (RS256 JWKS)</span>
          </div>
          <div className="sec-point">
            <ShieldCheck size={15} />
            <span>Each user&apos;s recipes isolated by Cosmos partition key</span>
          </div>
        </div>

        <p className="muted-copy" style={{ textAlign: 'center' }}>
          <LegalLinks />
        </p>
      </div>
    </div>
  );
}
