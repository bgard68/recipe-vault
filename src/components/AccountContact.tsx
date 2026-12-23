import { Mail } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';
import { useContactEmail } from '../hooks/useContactEmail';
import '../share.css';
import { isFocusLost } from '../utils/focus';
import { buildMailtoLink } from '../utils/shareLink';
import { EmailAddress } from './EmailAddress';

/**
 * The email has a line for the sign-in address, which the user fills in: nothing about them is put in
 * the link.
 */
const deletionLink = (address: string) =>
  buildMailtoLink(address, 'Delete my RecipeVault account', [
    'Please delete my RecipeVault account.',
    '',
    'The email address I sign in with: ',
  ]);

const questionLink = (address: string) => buildMailtoLink(address, 'RecipeVault privacy question', []);

/** The account window's card for reaching the person who runs the app, in private. */
export function AccountContact() {
  const { state, loading, load } = useContactEmail();
  const answerRef = useRef<HTMLDivElement>(null);
  const answered = state.kind === 'shown' || state.kind === 'none';

  // The button just pressed is gone, so focus goes to what replaced it, which is then read out. A
  // user who moved the focus is left alone. A layout effect, so that the focus is never lost in between.
  useLayoutEffect(() => {
    if (answered && isFocusLost()) answerRef.current?.focus();
  }, [answered]);

  return (
    <section className="security-card">
      <h3>
        <Mail size={16} className="inline-icon" aria-hidden="true" /> Delete My Account or Ask About Privacy
      </h3>
      <p className="muted-copy">
        To have your sign-in account deleted, or to ask about your privacy, email the person who runs
        RecipeVault. Before you ask for deletion, delete everything under “Delete My Data”: without the
        account you can no longer do that yourself.
      </p>

      {state.kind === 'failed' && (
        <div className="form-error" role="alert">
          {state.problem}
        </div>
      )}

      {answered ? (
        <div ref={answerRef} className="share-link" role="group" aria-label="Contact" tabIndex={-1}>
          {state.kind === 'shown' ? (
            <>
              <p className="share-strong">
                <EmailAddress address={state.address} />
              </p>
              <div className="share-actions">
                <a className="btn btn-secondary" href={deletionLink(state.address)}>
                  Ask to Delete My Account
                </a>
                <a className="btn btn-secondary" href={questionLink(state.address)}>
                  Ask About Privacy
                </a>
              </div>
              <p className="muted-copy">
                Both open your email app, and nothing is sent until you send it. To have your account
                deleted, write the email address you sign in with, so that it can be found.
              </p>
            </>
          ) : (
            <p className="muted-copy">
              There is no contact email right now. The{' '}
              <a className="text-link" href="/privacy.html" target="_blank" rel="noopener">
                privacy page
              </a>{' '}
              says what else you can do.
            </p>
          )}
        </div>
      ) : (
        <div>
          {/* Not disabled while it loads, which would drop the focus; a second press does nothing. */}
          <button type="button" className="btn btn-secondary" aria-disabled={loading} onClick={() => void load()}>
            <Mail size={16} aria-hidden="true" />
            {loading ? 'Loading…' : state.kind === 'failed' ? 'Try Again' : 'Show Contact Email'}
          </button>
        </div>
      )}
    </section>
  );
}
