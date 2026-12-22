import { X } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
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
      onClick={(e) => {
        // Rendered inside another dialog, the click would close that one too.
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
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
