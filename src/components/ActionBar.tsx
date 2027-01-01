import { X } from 'lucide-react';
import '../actionBar.css';
import type { ActionBarState } from '../hooks/useActionBar';
import { plainText, type BarText } from '../types/actionOffer';
import { ignoreHeldEnter } from '../utils/ignoreHeldEnter';

function Line({ text }: { text: BarText }) {
  if (typeof text === 'string') return text;
  return (
    <>
      <span>{text.before}</span>
      <span className="action-bar-name">{text.name}</span>
      <span>{text.after}</span>
    </>
  );
}

/**
 * One line at the bottom of the page, where the toast is, with a button for what can be done about it. It
 * never takes the focus: rendered first in <main>, it is one Tab away from there.
 */
export function ActionBar({ bar }: { bar: ActionBarState }) {
  const { offer, running } = bar;
  let said = offer?.hint ?? '';
  if (offer && running) said = plainText(offer.running);
  return (
    <div>
      {/* Always in the page, or a screen reader may miss its text. */}
      <span className="sr-only" role="status">
        {said}
      </span>
      {offer && (
        <div
          ref={bar.barRef}
          className={`action-bar no-print${bar.covered ? ' covered' : ''}${offer.failed && !running ? ' failed' : ''}`}
          onPointerEnter={() => bar.holdPointer(true)}
          onPointerLeave={() => bar.holdPointer(false)}
          onFocus={() => bar.holdFocus(true)}
          onBlur={(e) => bar.holdFocus(e.currentTarget.contains(e.relatedTarget))}
        >
          {offer.failed && !running ? (
            <p key="failed" className="action-bar-text" role="alert">
              <Line text={offer.text} />
            </p>
          ) : (
            <p key="text" className="action-bar-text" title={plainText(offer.text)}>
              <Line text={running ? offer.running : offer.text} />
            </p>
          )}
          <button
            type="button"
            className="action-bar-button"
            // Not `disabled`, which would take the keyboard's focus off it: a press is ignored instead.
            aria-disabled={running}
            onKeyDown={ignoreHeldEnter}
            onClick={bar.press}
          >
            {offer.action}
          </button>
          {offer.lasts === null && (
            <button
              type="button"
              className="action-bar-close"
              aria-label="Close"
              aria-disabled={running}
              onClick={bar.close}
            >
              <X size={18} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
