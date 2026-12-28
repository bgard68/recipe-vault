import { X } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { useBackdropClose } from '../hooks/useBackdropClose';
import { useBackStep } from '../hooks/useBackStep';
import { useDialogFocus } from '../hooks/useDialogFocus';

interface DialogFrameProps {
  title: string;
  /** The Close button and the browser's Back. Escape and a click outside too, unless they are given. */
  onClose: () => void;
  onEscape?: () => void;
  onOutsideClick?: () => void;
  /** Class names added to the backdrop's and to the panel's own. */
  backdropClassName?: string;
  panelClassName?: string;
  /** Under the part that scrolls, where it stays in view. */
  footer?: ReactNode;
  children: ReactNode;
}

const classes = (...names: (string | undefined)[]): string => names.filter(Boolean).join(' ');

/**
 * The frame of a small dialog: heading, Close, Escape, a click outside, the browser's Back, and
 * focus. The meal plan's dialogs and "Add from recipes" on the shopping list are in it.
 */
export function DialogFrame(props: DialogFrameProps) {
  const { title, onClose, onEscape = onClose, onOutsideClick = onClose, footer, children } = props;
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  useDialogFocus(panelRef);
  const backdrop = useBackdropClose(onOutsideClick);
  useBackStep(onClose);

  useEffect(() => {
    // On document, not window, so stopPropagation keeps this Escape from also closing what is
    // underneath (a recipe's window), which listens on window.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onEscape();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onEscape]);

  return (
    <div
      className={classes('modal-backdrop', props.backdropClassName)}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onMouseDown={backdrop.onMouseDown}
      onClick={(e) => {
        // The click is this dialog's alone, not for anything it may be rendered in.
        e.stopPropagation();
        backdrop.onClick(e);
      }}
    >
      <div ref={panelRef} className={classes('modal-panel modal-small', props.panelClassName)} tabIndex={-1}>
        <div className="modal-header">
          <h2 id={titleId} className="modal-heading">
            {title}
          </h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        <div className="form-scroll">{children}</div>
        {footer}
      </div>
    </div>
  );
}
