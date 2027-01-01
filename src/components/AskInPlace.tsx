import { useEffect, useId, useRef, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { isFocusLost } from '../utils/focus';

/** For the button that asks. Its text, name and class are the caller's. */
export interface AskButtonProps {
  ref: RefObject<HTMLButtonElement | null>;
  type: 'button';
  disabled: boolean;
  onClick: () => void;
}

interface AskInPlaceProps {
  question: string;
  /** After the question: what the answer means. */
  note: string;
  confirmLabel: string;
  /** An action runs. */
  busy: boolean;
  asking: boolean;
  onAsk: (asking: boolean) => void;
  onConfirm: () => void;
  /** What the question takes the place of, with the button that asks. */
  children: (askButton: AskButtonProps) => ReactNode;
}

/** The second click of a double click can land on a button that has just come: it is no answer. */
const unlessDoubled = (answer: () => void) => (e: MouseEvent) => {
  if (e.detail <= 1) answer();
};

/** Asks before something is done that cannot be undone, in the place of the button that does it. */
export function AskInPlace(props: AskInPlaceProps) {
  const { question, note, confirmLabel, busy, asking, onAsk, onConfirm, children } = props;
  const id = useId();
  const questionRef = useRef<HTMLDivElement>(null);
  const askRef = useRef<HTMLButtonElement>(null);
  const wasAsking = useRef(false);
  // The question gets the focus, not its red button, which a held Enter key would press. After Cancel the
  // button that asked has it again, unless another question has taken it. After the answer that button is
  // disabled, and the caller sees to the focus.
  useEffect(() => {
    if (asking) questionRef.current?.focus();
    else if (wasAsking.current && isFocusLost()) askRef.current?.focus();
    wasAsking.current = asking;
  }, [asking]);

  if (!asking) return children({ ref: askRef, type: 'button', disabled: busy, onClick: () => onAsk(true) });
  // The key keeps React from making the question into what comes back, which would then still have the focus.
  return (
    <div key="question" ref={questionRef} className="confirm-delete" role="group" aria-labelledby={id} tabIndex={-1}>
      <div id={id} className="confirm-delete-text">
        <strong>{question}</strong> {note}
      </div>
      <div className="confirm-delete-actions">
        <button
          type="button"
          className="btn btn-danger"
          disabled={busy}
          onClick={unlessDoubled(() => {
            onAsk(false);
            onConfirm();
          })}
        >
          {confirmLabel}
        </button>
        <button type="button" className="btn btn-ghost" onClick={unlessDoubled(() => onAsk(false))}>
          Cancel
        </button>
      </div>
    </div>
  );
}
