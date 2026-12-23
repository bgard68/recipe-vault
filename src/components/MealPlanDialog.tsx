import { X } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { useBackdropClose } from '../hooks/useBackdropClose';
import { useBackStep } from '../hooks/useBackStep';
import { useDialogFocus } from '../hooks/useDialogFocus';
import '../mealPlan.css';

interface MealPlanDialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
}

/** The frame of the meal plan's dialogs: heading, Close, Escape, a click outside, and focus. */
export function MealPlanDialog({ title, onClose, children }: MealPlanDialogProps) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  useDialogFocus(panelRef);
  const backdrop = useBackdropClose(onClose);
  useBackStep(onClose);

  useEffect(() => {
    // On document, not window, so stopPropagation keeps this Escape from also closing the
    // recipe underneath, which listens on window.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      className="modal-backdrop"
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
      <div ref={panelRef} className="modal-panel modal-small" tabIndex={-1}>
        <div className="modal-header">
          <h2 id={titleId} className="modal-heading">
            {title}
          </h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={20} />
          </button>
        </div>
        <div className="form-scroll">{children}</div>
      </div>
    </div>
  );
}
