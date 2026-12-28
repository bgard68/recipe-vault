import { ChevronRight } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import '../signIn.css';
import { reportError } from '../utils/errors';
import { strongPassword } from '../utils/strongPassword';
import { ChefFace, FoodRow } from './PasswordArt';

const COPIED = 'Copied. Paste it when Microsoft asks for a password.';
const COPY_REFUSED =
  'Your browser did not allow copying. The password is now shown and selected, so you can copy it yourself.';
const NEW_ONE = 'New password made. Copy it again if you copied the old one.';
/** Under a shown password: read on a page, a comma passes for a break in it or the end of it. */
const ONE_COMMA = 'The comma is part of it.';
const MORE_COMMAS = 'Every comma is part of it.';
const NO_PASSWORD = "This browser could not make a password. Choose your own on Microsoft's page.";
/** "New one" made none while there is a password: that one is kept as it was, shown or hidden. */
const NOT_REPLACED = 'This browser could not make a new one. The password shown is unchanged.';

/** A new password, or none where this browser cannot make one: that is logged, and the card says so. */
function newPassword(): string | undefined {
  try {
    return strongPassword();
  } catch (err) {
    // strongPassword throws when crypto.getRandomValues is missing or fails (an old or locked-down browser),
    // and when the numbers it gets make no password within its limit. Nothing else is called here. Saying so
    // on the card is all there is to do: a password made another way would be a weaker one, and the person
    // can choose their own. The error names no password.
    reportError('Make a password', err);
    return undefined;
  }
}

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

  // A password left on the screen is hidden once the page is: behind another tab, minimised, or on a phone
  // that is locked. As with Hide, it is kept, and Copy and Show still have it. Not when the window merely
  // loses the focus: that is the person typing on Microsoft's page, with this one beside it.
  useEffect(() => {
    const hideWithThePage = () => {
      if (document.visibilityState !== 'hidden') return;
      setMade((made) => (made.shown ? { ...made, shown: false, message: '' } : made));
    };
    document.addEventListener('visibilitychange', hideWithThePage);
    return () => document.removeEventListener('visibilitychange', hideWithThePage);
  }, []);

  /**
   * Opened again, it has the same password, hidden: it may be the one that was copied. Opened without one, it
   * makes one, and says so where it could not.
   */
  const toggle = () => {
    const made = password !== '' || isOpen ? password : newPassword();
    const failed = made === undefined;
    setMade({ password: made ?? '', shown: false, message: failed ? NO_PASSWORD : '', times: failed ? times + 1 : times });
    setIsOpen(!isOpen);
  };

  /**
   * Where no new one could be made, the old one is kept: it may be the one that was copied. The message says
   * that it is unchanged, or, with no old one either, what the first failure said.
   */
  const another = () => {
    const made = newPassword();
    const notMade = password === '' ? NO_PASSWORD : NOT_REPLACED;
    setMade({ password: made ?? password, shown, message: made === undefined ? notMade : NEW_ONE, times: times + 1 });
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
          {/* Without a password there is nothing to show or to copy: only "New one", to try again. */}
          {password !== '' && (
            <div className="password-box">
              <span className="password-lines">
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
                {/* Beside the password and not in it: selecting the password, as a refused copy does, leaves
                    the note out. Not a message either: it is read after the password, in its place. */}
                {shown && (
                  <span className="password-note">{password.split(',').length > 2 ? MORE_COMMAS : ONE_COMMA}</span>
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
          )}
          <div className="password-actions">
            {password !== '' && (
              <button type="button" className="btn btn-secondary" onClick={() => void copy()}>
                Copy
              </button>
            )}
            <button type="button" className="btn btn-secondary" onClick={another}>
              New one
            </button>
          </div>
          <p className="muted-copy password-status" role="status">
            {/* A new element each time, so that the same words are announced again. */}
            <span key={times}>{message}</span>
          </p>
          {/* "This one" is a password: without one, the message above says what to do instead. */}
          {password !== '' && (
            <p className="muted-copy">
              Microsoft emails you a code first, then asks for a password. Come back here then and copy this one, and
              let your browser save it when it asks. It is made in your browser: RecipeVault never saves or sends it.
            </p>
          )}
        </>
      )}
    </div>
  );
}
