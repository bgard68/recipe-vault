import type { LucideIcon } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import '../backupPhotos.css';
import { useBackdropClose } from '../hooks/useBackdropClose';
import { useBackStep } from '../hooks/useBackStep';
import { INITIAL_FOCUS_ATTRIBUTE, useDialogFocus } from '../hooks/useDialogFocus';
import { ignoreHeldEnter } from '../utils/ignoreHeldEnter';
import { progressToAnnounce } from '../utils/photoMessages';

/**
 * For the button that takes the focus when a step begins. The Enter key pressed for the last step may
 * still be down then.
 */
export const FIRST_BUTTON = { [INITIAL_FOCUS_ATTRIBUTE]: true, onKeyDown: ignoreHeldEnter };

interface PhotoTransferModalProps {
  icon: LucideIcon;
  title: string;
  /** What is going on, or how it ended. */
  text: string;
  /** While pictures are being moved: how far it is. */
  progress?: { done: number; total: number };
  /** The buttons, one of them with FIRST_BUTTON. */
  children: ReactNode;
  /** Escape, Back, and a click beside the window unless pictures are being moved. False: it stays open. */
  onLeave: () => boolean | void;
}

/** The window for moving a backup's pictures, in either direction. It stays the same one from step to step. */
export function PhotoTransferModal({ icon: Icon, title, text, progress, children, onLeave }: PhotoTransferModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  useDialogFocus(panelRef);
  // A click beside it, easily made by accident, must not throw away minutes of work.
  const backdrop = useBackdropClose(() => {
    if (!progress) onLeave();
  });
  useBackStep(onLeave);

  useEffect(() => {
    // On document, as in ImportRepeatsDialog, so a window listener underneath does not get it too.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onLeave();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onLeave]);

  // The button that had the focus went with the last step.
  const moving = progress !== undefined;
  useEffect(() => {
    panelRef.current?.querySelector<HTMLElement>(`[${INITIAL_FOCUS_ATTRIBUTE}]`)?.focus();
  }, [moving]);

  return (
    <div
      className="modal-backdrop no-print"
      role="dialog"
      aria-modal="true"
      aria-labelledby="photo-transfer-title"
      aria-describedby="photo-transfer-text"
      {...backdrop}
    >
      <div ref={panelRef} className="modal-panel modal-small" tabIndex={-1}>
        <div className="modal-header">
          <div className="header-badges">
            <Icon size={20} className="accent-icon" aria-hidden="true" />
            <h2 id="photo-transfer-title" className="modal-heading">
              {title}
            </h2>
          </div>
        </div>

        <div className="form-scroll backup-photos">
          {/* A status, so that a screen reader reads the next step's text, too. */}
          <p id="photo-transfer-text" className="muted-copy" role="status" style={{ overflowWrap: 'anywhere' }}>
            {text}
          </p>
          {progress && (
            <div>
              <p className="backup-photos-count">{`${progress.done} of ${progress.total}`}</p>
              <progress value={progress.done} max={progress.total} aria-label="Photos done" />
            </div>
          )}
          {/* Always in the page, or a screen reader may miss its text. */}
          <p className="sr-only" role="status">
            {progress && progressToAnnounce(progress.done, progress.total)}
          </p>
          <div className="backup-photos-actions">{children}</div>
        </div>
      </div>
    </div>
  );
}
