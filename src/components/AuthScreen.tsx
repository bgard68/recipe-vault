import { BookOpen, CalendarDays, ChefHat, KeyRound, Link, Lock, LogIn, ShieldCheck, ShoppingCart, User } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { SignInActions } from '../hooks/useSession';
import '../signIn.css';
import type { AuthSessionState, StorageMode } from '../types/recipe';
import { EntraSignIn } from './EntraSignIn';
import { LegalLinks } from './LegalLinks';

/** What the app does. The last two are about an account, which local preview does not have. */
const BENEFITS = [
  { icon: BookOpen, text: 'Save your recipes, or paste in the text of one you found' },
  { icon: CalendarDays, text: 'Plan your meals for the week' },
  { icon: ShoppingCart, text: 'Build a shopping list from your recipes' },
  { icon: Link, text: 'Share a recipe with a link, and turn the link off at any time', needsAccount: true },
  { icon: Lock, text: 'Your recipes are private to your account unless you share one', needsAccount: true },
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

        {stillSignedIn ? (
          <div className="auth-form">
            <button type="button" className="btn btn-primary auth-submit" onClick={stillSignedIn.tryAgain}>
              Try again
            </button>
            <button type="button" className="btn btn-secondary auth-submit" onClick={stillSignedIn.signOut}>
              Sign out
            </button>
          </div>
        ) : signIn.entraConfigured ? (
          <div className="auth-form">
            <EntraSignIn signIn={signIn} onAuthenticated={onAuthenticated} />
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

        <ul className="auth-security-notes sign-in-benefits">
          {BENEFITS.filter(({ needsAccount }) => signIn.entraConfigured || !needsAccount).map(({ icon: Icon, text }) => (
            <li key={text} className="sec-point">
              <Icon size={15} aria-hidden="true" />
              <span>{text}</span>
            </li>
          ))}
        </ul>

        <p className="muted-copy" style={{ textAlign: 'center' }}>
          <LegalLinks />
        </p>
      </div>
    </div>
  );
}
