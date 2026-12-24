import {
  LogOut,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useBackdropClose } from '../hooks/useBackdropClose';
import { useBackStep } from '../hooks/useBackStep';
import { useDialogFocus } from '../hooks/useDialogFocus';
import type { AuthSessionState } from '../types/recipe';
import { errorMessage as messageOf, reportError } from '../utils/errors';
import { AccountContact } from './AccountContact';
import { EmailAddress } from './EmailAddress';
import { SignInTimeLeft } from './SignInTimeLeft';
import { StopAllSharing } from './StopAllSharing';

interface SecurityModalProps {
  session: AuthSessionState;
  onClose: () => void;
  /** From useSession: fetches a fresh token; resolves to the updated session. */
  onRefreshToken: () => Promise<AuthSessionState | null>;
  onSessionUpdated: (session: AuthSessionState) => void;
  onSignOut: () => void;
  /** Opens the delete-my-data dialog. */
  onDeleteAllData: () => void;
}

export function SecurityModal({
  session,
  onClose,
  onRefreshToken,
  onSessionUpdated,
  onSignOut,
  onDeleteAllData,
}: SecurityModalProps) {
  const [refreshing, setRefreshing] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // While all links are being stopped the window stays open, or a failure would go unseen.
  const [stoppingLinks, setStoppingLinks] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  useDialogFocus(panelRef);
  const backdrop = useBackdropClose(() => {
    if (!stoppingLinks) onClose();
  });
  useBackStep(() => {
    if (stoppingLinks) return false;
    onClose();
  });
  const isEntra = session.provider === 'entra-external-id';

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !stoppingLinks) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, stoppingLinks]);

  const handleRefresh = async () => {
    setRefreshing(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const updated = await onRefreshToken();
      if (updated) {
        onSessionUpdated(updated);
        setStatusMessage('Your sign-in was renewed.');
      }
    } catch (err) {
      reportError('Refresh token', err);
      setErrorMessage(messageOf(err, 'Could not renew your sign-in.'));
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="security-modal-title"
      {...backdrop}
    >
      <div ref={panelRef} className="modal-panel modal-large" tabIndex={-1}>
        <div className="modal-header">
          <div className="header-badges">
            <ShieldCheck size={20} className="accent-icon" />
            <h2 id="security-modal-title" className="modal-heading">
              Account &amp; Security
            </h2>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={stoppingLinks}
            aria-label="Close security settings"
          >
            <X size={20} />
          </button>
        </div>

        <div className="form-scroll">
          {statusMessage && (
            <div className="alert-banner alert-success" role="status">
              <ShieldCheck size={18} />
              <span>{statusMessage}</span>
            </div>
          )}

          {errorMessage && (
            <div className="form-error" role="alert">
              {errorMessage}
            </div>
          )}

          <section className="security-card">
            <div className="section-heading">
              <h3>Your Account</h3>
              {isEntra && (
                <button
                  type="button"
                  className="btn btn-secondary small"
                  onClick={() => void handleRefresh()}
                  disabled={refreshing}
                >
                  <RefreshCw size={14} className={refreshing ? 'spin' : ''} />
                  {refreshing ? 'Renewing…' : 'Renew Sign-In'}
                </button>
              )}
            </div>

            <div className="detail-stats">
              <div className="stat-box">
                <div>
                  <span className="stat-label">Name</span>
                  <strong>{session.displayName}</strong>
                </div>
              </div>
              <div className="stat-box">
                <div>
                  <span className="stat-label">Email</span>
                  <strong>{session.email ? <EmailAddress address={session.email} /> : '—'}</strong>
                </div>
              </div>
              <div className="stat-box">
                <div>
                  <span className="stat-label">Signed In With</span>
                  <strong>{isEntra ? 'Microsoft' : 'Local Preview'}</strong>
                </div>
              </div>
              {session.tokenExpiresAt && (
                <div className="stat-box">
                  <div>
                    <span className="stat-label">Sign-In Good For</span>
                    <strong>
                      <SignInTimeLeft expiresAt={session.tokenExpiresAt} />
                    </strong>
                  </div>
                </div>
              )}
            </div>

            <p className="muted-small">
              User ID: <code>{session.userId}</code>
            </p>
          </section>

          {isEntra && (
            <section className="security-card">
              <h3>
                <ShieldCheck size={16} className="inline-icon" /> Microsoft Handles Your Sign-In
              </h3>
              <p className="muted-copy">
                Microsoft handles your password. RecipeVault never sees what you type there, and never
                stores it. Your sign-in usually renews by itself while you use the app.
              </p>
            </section>
          )}

          <section className="security-card danger-zone">
            <h3>
              <ShieldAlert size={16} className="inline-icon" /> Think Someone Else Got In?
            </h3>
            <p className="muted-copy">
              Sign out here, in any other tab where you signed in, and on every other device you use:
              signing out here does not sign out the others. If somebody else may know your password,
              change it too.
            </p>
            <div>
              <button
                type="button"
                className="btn btn-danger-outline"
                onClick={onSignOut}
              >
                <LogOut size={16} />
                Sign Out Here
              </button>
            </div>
          </section>

          {/* Recipes kept only in this browser cannot be shared (see onShare in App.tsx). */}
          {session.storage !== 'browser-local' && <StopAllSharing onBusyChange={setStoppingLinks} />}

          <section className="security-card danger-zone">
            <h3>
              <Trash2 size={16} className="inline-icon" /> Delete My Data
            </h3>
            <p className="muted-copy">
              Choose to delete your recipes, meal plan, shopping list, or all of them. This cannot be
              undone.
            </p>
            <div>
              <button
                type="button"
                className="btn btn-danger-outline"
                onClick={onDeleteAllData}
                disabled={stoppingLinks}
              >
                <Trash2 size={16} />
                Delete My Data…
              </button>
            </div>
          </section>

          {/* Only a Microsoft sign-in has an account that somebody else has to delete. */}
          {isEntra && <AccountContact />}
        </div>
      </div>
    </div>
  );
}
