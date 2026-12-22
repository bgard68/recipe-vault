import {
  LogOut,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useDialogFocus } from '../hooks/useDialogFocus';
import type { AuthSessionState } from '../types/recipe';
import { errorMessage as messageOf, reportError } from '../utils/errors';

interface SecurityModalProps {
  session: AuthSessionState;
  onClose: () => void;
  /** From useSession: fetches a fresh token; resolves to the updated session. */
  onRefreshToken: () => Promise<AuthSessionState | null>;
  onSessionUpdated: (session: AuthSessionState) => void;
  onSignOut: () => void;
  /** Opens the delete-all-my-recipes confirmation. */
  onDeleteAllData: () => void;
}

function formatExpiryCountdown(isoDate: string | null): string {
  if (!isoDate) return 'Local preview';
  const diffSec = Math.max(0, Math.floor((new Date(isoDate).getTime() - Date.now()) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

export function SecurityModal({
  session,
  onClose,
  onRefreshToken,
  onSessionUpdated,
  onSignOut,
  onDeleteAllData,
}: SecurityModalProps) {
  const [countdown, setCountdown] = useState(() =>
    formatExpiryCountdown(session.tokenExpiresAt)
  );
  const [refreshing, setRefreshing] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  useDialogFocus(panelRef);

  useEffect(() => {
    const id = window.setInterval(() => {
      setCountdown(formatExpiryCountdown(session.tokenExpiresAt));
    }, 1000);
    return () => window.clearInterval(id);
  }, [session.tokenExpiresAt]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleRefresh = async () => {
    setRefreshing(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const updated = await onRefreshToken();
      if (updated) {
        onSessionUpdated(updated);
        setStatusMessage('Fresh signed token acquired silently from Microsoft Entra.');
      }
    } catch (err) {
      reportError('Refresh token', err);
      setErrorMessage(messageOf(err, 'Token refresh failed.'));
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
      onClick={onClose}
    >
      <div
        ref={panelRef}
        className="modal-panel modal-large"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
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
              <h3>Signed-In Identity</h3>
              {session.provider === 'entra-external-id' && (
                <button
                  type="button"
                  className="btn btn-secondary small"
                  onClick={() => void handleRefresh()}
                  disabled={refreshing}
                >
                  <RefreshCw size={14} className={refreshing ? 'spin' : ''} />
                  {refreshing ? 'Refreshing...' : 'Refresh Token'}
                </button>
              )}
            </div>

            <div className="detail-stats">
              <div className="stat-box">
                <div>
                  <span className="stat-label">Account</span>
                  <strong>{session.displayName}</strong>
                </div>
              </div>
              <div className="stat-box">
                <div>
                  <span className="stat-label">Email</span>
                  <strong>{session.email || '—'}</strong>
                </div>
              </div>
              <div className="stat-box">
                <div>
                  <span className="stat-label">Provider</span>
                  <strong>
                    {session.provider === 'entra-external-id'
                      ? 'Entra External ID'
                      : 'Local Preview'}
                  </strong>
                </div>
              </div>
              <div className="stat-box">
                <div>
                  <span className="stat-label">Token TTL</span>
                  <strong>{countdown}</strong>
                </div>
              </div>
            </div>

            <p className="muted-small">
              Cosmos DB partition key: <code>{session.userId}</code>
            </p>
          </section>

          <section className="security-card">
            <h3>
              <ShieldCheck size={16} className="inline-icon" /> Managed by Microsoft Entra
              External ID
            </h3>
            <p className="muted-copy">
              Passwords, one-time email passcodes, MFA, brute-force protection, and signing-key
              rotation (RS256 JWKS) are all handled by Microsoft—your Cosmos DB database never
              stores a single password or refresh token.
            </p>
          </section>

          <section className="security-card danger-zone">
            <h3>
              <ShieldAlert size={16} className="inline-icon" /> Suspect Account Compromise?
            </h3>
            <p className="muted-copy">
              Sign out here immediately. To revoke <strong>every</strong> active device across
              all browsers, open your Microsoft Entra External ID portal →{' '}
              <strong>Users → Revoke sessions</strong> (or run Microsoft Graph{' '}
              <code>POST /users/{'{id}'}/revokeSignInSessions</code>). Your recipes remain
              safely isolated under your <code>userId</code> in Cosmos DB.
            </p>
            <div>
              <button
                type="button"
                className="btn btn-danger-outline"
                onClick={onSignOut}
              >
                <LogOut size={16} />
                Sign Out This Device
              </button>
            </div>
          </section>

          <section className="security-card danger-zone">
            <h3>
              <Trash2 size={16} className="inline-icon" /> Delete All My Recipes
            </h3>
            <p className="muted-copy">
              Permanently deletes every recipe in your account. This cannot be undone: export a
              backup first if you may want them back.
            </p>
            <div>
              <button type="button" className="btn btn-danger-outline" onClick={onDeleteAllData}>
                <Trash2 size={16} />
                Delete All My Recipes…
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
