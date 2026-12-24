import { ChevronRight } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import '../signIn.css';
import { reportError } from '../utils/errors';
import { strongPassword } from '../utils/strongPassword';
import { ChefFace, FoodRow } from './PasswordArt';

const COPIED = 'Copied. Paste it when Microsoft asks for a password.';
const COPY_REFUSED =
  'Your browser did not allow copying. The password is now shown and selected, so you can copy it yourself.';
const NEW_ONE = 'New password made. Copy it again if you copied the old one.';

/**
 * Makes a password for somebody who is about to create an account, to be pasted on Microsoft's page. It is
 * only in this component's state: never stored, sent or logged, and gone with the page.
 */
export function PasswordMaker() {
  const [isOpen, setIsOpen] = useState(false);
  // `times` counts the messages: the same words again are a new message.
  const [{ password, shown, message, times }, setMade] = useState({ password: '', shown: false, message: '', times: 0 });
  const passwordRef = useRef<HTMLSpanElement>(null);

  // Once the refusal has put the password on the screen.
  useLayoutEffect(() => {
    if (message === COPY_REFUSED && passwordRef.current) getSelection()?.selectAllChildren(passwordRef.current);
  }, [message, times]);

  /** Opened again, it has the same password, hidden: it may be the one that was copied. */
  const toggle = () => {
    setMade({ password: password || strongPassword(), shown: false, message: '', times });
    setIsOpen(!isOpen);
  };

  const copy = async () => {
    let outcome: { message: string; shown?: boolean } = { message: COPIED };
    try {
      await navigator.clipboard.writeText(password);
    } catch (err) {
      // writeText rejects when the browser or the user refuses it, and navigator.clipboard is missing on a
      // page without https (TypeError). Either way the user can copy it by hand.
      reportError('Copy the new password', err);
      outcome = { message: COPY_REFUSED, shown: true };
    }
    // Nothing is said about a password that "New one" has replaced meanwhile.
    setMade((made) => (made.password === password ? { ...made, ...outcome, times: made.times + 1 } : made));
  };

  return (
    <div className="password-maker">
      <button type="button" className="password-toggle" aria-expanded={isOpen} onClick={toggle}>
        <ChevronRight size={18} aria-hidden="true" />
        New here? Make a strong password
      </button>
      {isOpen && (
        <>
          <div className="password-box">
            {/* Not translated: a browser may send the text of a page to a translation service. */}
            <span ref={passwordRef} className="password-text" translate="no">
              {shown ? (
                password
              ) : (
                <>
                  <span className="sr-only">Password hidden</span>
                  <FoodRow />
                </>
              )}
            </span>
            <button
              type="button"
              className="password-show"
              onClick={() => setMade({ password, shown: !shown, message: '', times })}
            >
              <ChefFace looking={shown} />
              <span>
                {shown ? 'Hide' : 'Show'}
                <span className="sr-only"> password</span>
              </span>
            </button>
          </div>
          <div className="password-actions">
            <button type="button" className="btn btn-secondary" onClick={() => void copy()}>
              Copy
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setMade({ password: strongPassword(), shown, message: NEW_ONE, times: times + 1 })}
            >
              New one
            </button>
          </div>
          <p className="muted-copy password-status" role="status">
            {/* A new element each time, so that the same words are announced again. */}
            <span key={times}>{message}</span>
          </p>
          <p className="muted-copy">
            Microsoft emails you a code first, then asks for a password. Come back here then and copy this one, and
            let your browser save it when it asks. It is made in your browser: RecipeVault never saves or sends it.
          </p>
        </>
      )}
    </div>
  );
}
