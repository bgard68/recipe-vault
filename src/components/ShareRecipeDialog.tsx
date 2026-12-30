import { Copy, Link, Send, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useBackdropClose } from '../hooks/useBackdropClose';
import { useBackStep } from '../hooks/useBackStep';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { useShareLink } from '../hooks/useShareLink';
import '../share.css';
import type { Recipe } from '../types/recipe';
import { deviceSender, hasShareMenu } from '../utils/deviceShare';
import { reportError } from '../utils/errors';
import { isFocusLost } from '../utils/focus';

interface ShareRecipeDialogProps {
  recipe: Recipe;
  onClose: () => void;
}

/** Turns sharing of one recipe on and off. Another recipe starts afresh, without this one's link. */
export function ShareRecipeDialog({ recipe, onClose }: ShareRecipeDialogProps) {
  return <ShareDialogPanel key={recipe.id} recipe={recipe} onClose={onClose} />;
}

type Share = ReturnType<typeof useShareLink>;

function statusText({ status, link, doing }: Share): string {
  if (doing === 'create') return 'Making a link…';
  if (doing === 'stop') return 'Turning sharing off…';
  if (status === 'checking') return 'Checking whether this recipe is shared…';
  if (status === 'off') return 'Sharing is off.';
  if (status === 'unknown') return 'We do not know whether sharing is on.';
  // The API says only that there is a link, not whether it works: sharing may be paused.
  return link
    ? `Sharing is on. ${hasShareMenu() ? 'Copy or send' : 'Copy'} the link now: it is shown only this once.`
    : 'This recipe already has a link. It cannot be shown again. To get one you can copy, make a new link.';
}

function ShareDialogPanel({ recipe, onClose }: ShareRecipeDialogProps) {
  const share = useShareLink(recipe.id);
  const { status, link, problem, doing, ended } = share;
  const [confirming, setConfirming] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  useDialogFocus(panelRef);
  const busy = doing !== null;
  const backdrop = useBackdropClose(() => {
    // A stray click must not lose a link that cannot be shown again.
    if (!busy && !link) onClose();
  });
  // As Escape does, also with a link shown.
  useBackStep(() => {
    if (busy) return false;
    onClose();
  });

  useEffect(() => {
    if (ended) onClose();
  }, [ended, onClose]);

  useEffect(() => {
    // On document, not window, so stopPropagation keeps this Escape from also reaching the recipe
    // view's window listener underneath, which would close that too.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (!busy) onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [busy, onClose]);

  // The button just pressed may be gone or disabled now. Without this, focus would be on the page
  // behind the dialog.
  useEffect(() => {
    if (isFocusLost()) panelRef.current?.focus();
  }, [busy, status, link, confirming]);

  if (ended) return null;

  const makeLink = () => {
    setConfirming(false);
    void share.createLink();
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-title"
      aria-describedby="share-facts"
      {...backdrop}
    >
      <div ref={panelRef} className="modal-panel modal-small" tabIndex={-1}>
        <div className="modal-header">
          <div className="header-badges">
            <Link size={20} className="accent-icon" aria-hidden="true" />
            <h2 id="share-title" className="modal-heading">
              Share recipe
            </h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} disabled={busy} aria-label="Close sharing">
            <X size={20} />
          </button>
        </div>

        <div className="form-scroll">
          <p className="share-strong">{recipe.title}</p>
          <ul id="share-facts" className="share-facts">
            <li>Anyone with the link can see this recipe, without signing in.</li>
            <li>The web addresses of its photo and its source are visible too.</li>
            {recipe.photo && <li>Your photo isn&apos;t shared.</li>}
            <li>Your chef&apos;s notes, your rating and your name are not shown.</li>
            <li>If you edit the recipe later, people with the link see the changes.</li>
            <li>You can turn sharing off at any time. The link then stops working.</li>
          </ul>

          <p role="status" className="share-strong">
            {statusText(share)}
          </p>
          {problem && (
            <div className="form-error" role="alert">
              {problem}
            </div>
          )}

          {status === 'on' && link && !busy && <NewLink key={link} link={link} />}

          {confirming ? (
            <div className="security-card" role="group" aria-labelledby="share-confirm">
              <p id="share-confirm" className="share-strong">
                Make a new link? The old link stops working for everyone who has it.
              </p>
              <div className="share-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setConfirming(false)}>
                  Keep the old link
                </button>
                <button type="button" className="btn btn-primary" onClick={makeLink}>
                  Replace the link
                </button>
              </div>
            </div>
          ) : (
            <div className="share-actions">
              {status === 'off' && (
                <button type="button" className="btn btn-primary" onClick={makeLink} disabled={busy}>
                  Create a link
                </button>
              )}
              {status === 'unknown' && (
                <button type="button" className="btn btn-secondary" onClick={share.checkAgain} disabled={busy}>
                  Check again
                </button>
              )}
              {status === 'on' && (
                <button type="button" className="btn btn-secondary" onClick={() => setConfirming(true)} disabled={busy}>
                  Make a new link
                </button>
              )}
              {(status === 'on' || status === 'unknown') && (
                <button
                  type="button"
                  className="btn btn-danger-outline"
                  onClick={() => void share.stopSharing()}
                  disabled={busy}
                >
                  Stop sharing
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const COPY_REFUSED =
  'Your browser did not let us copy the link. It is selected above: copy it with Ctrl+C (Cmd+C on a Mac), or press and hold it on a phone.';

/** The link just made, with a Copy button, and Send where the device has a share menu. */
function NewLink({ link }: { link: string }) {
  const [message, setMessage] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const copyRef = useRef<HTMLButtonElement>(null);
  const send = deviceSender(setMessage);

  // The link is shown only once, and on a small phone this button is below what can be seen when
  // it appears. Focus scrolls it into view, and it is the next thing to press. In a layout effect,
  // before it can be pressed: a later one could take the focus back from the link after a refusal.
  useLayoutEffect(() => copyRef.current?.focus(), []);

  const copy = async () => {
    setMessage('');
    try {
      await navigator.clipboard.writeText(link);
      setMessage('Link copied.');
    } catch (err) {
      // writeText rejects when the browser or the user refuses it, and navigator.clipboard is
      // missing on a page without https (TypeError). Either way the user can copy it by hand.
      reportError('Copy the share link', err);
      inputRef.current?.focus();
      inputRef.current?.select();
      setMessage(COPY_REFUSED);
    }
  };

  return (
    <div className="share-link">
      <label className="field">
        <span>Link to this recipe</span>
        <input ref={inputRef} type="text" name="shareLink" readOnly value={link} onFocus={(e) => e.target.select()} />
      </label>
      <div className="share-actions">
        <button ref={copyRef} type="button" className="btn btn-primary" onClick={() => void copy()}>
          <Copy size={16} aria-hidden="true" />
          Copy link
        </button>
        {send && (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setMessage('');
              send({ url: link });
            }}
          >
            <Send size={16} aria-hidden="true" />
            Send link
          </button>
        )}
      </div>
      <p role="status" className="muted-copy">
        {message}
      </p>
    </div>
  );
}
