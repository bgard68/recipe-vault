import { Upload } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useBackdropClose } from '../hooks/useBackdropClose';
import { useBackStep } from '../hooks/useBackStep';
import { INITIAL_FOCUS_ATTRIBUTE, useDialogFocus } from '../hooks/useDialogFocus';
import type { ImportRepeatsState } from '../hooks/useImportRepeats';
import { ignoreHeldEnter } from '../utils/ignoreHeldEnter';
import type { FoundRepeats, RepeatsChoice } from '../utils/importRepeats';
import { shorten } from '../utils/pastedText';
import { photosText } from '../utils/photoMessages';

const NAMED_TITLES = 3;
const MAX_TITLE_LENGTH = 40;

/** The first few titles, from the file: untrusted, so they are only ever rendered as text. */
function namesOf(repeated: FoundRepeats['repeated']): string {
  const names = repeated.slice(0, NAMED_TITLES).map(({ title }) => {
    const short = shorten(title, MAX_TITLE_LENGTH);
    return `“${short}${short === title ? '' : '…'}”`;
  });
  const others = repeated.length - names.length;
  if (others > 0) return `${names.join(', ')} and ${others} more`;
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
}

function descriptionOf({ total, repeated, photosToAdd = 0 }: FoundRepeats): string {
  if (repeated.length < total) {
    const are = repeated.length === 1 ? 'is' : 'are';
    return `${repeated.length} of the ${total} recipes in this file ${are} already in your list: ${namesOf(repeated)}.`;
  }
  const all = total === 1 ? 'The recipe in this file is' : `All ${total} recipes in this file are`;
  const nothingNew = photosToAdd === 0 ? ' There is nothing new to import.' : '';
  return `${all} already in your list.${nothingNew}`;
}

/** What "skip" does besides importing the new recipes, if there are any. */
function missingPhotosText(photosToAdd: number): string {
  return photosToAdd === 1
    ? 'One recipe in your list is missing its photo. This file has it.'
    : `${photosToAdd} recipes in your list are missing their photos. This file has them.`;
}

function copiesText({ total, repeated }: FoundRepeats): string {
  if (total === 1) return 'Adds another copy.';
  if (repeated.length === total) return 'Adds another copy of each.';
  const them = repeated.length === 1 ? 'the one' : `the ${repeated.length}`;
  return `Imports all ${total}, with another copy of ${them} above.`;
}

/** Shown while an import waits for the user's choice. App renders this, and so do the tests. */
export function ImportRepeatsDialog({ repeats }: { repeats: ImportRepeatsState }) {
  const { question } = repeats;
  return question && <ImportRepeatsModal found={question} onAnswer={question.answer} />;
}

interface ImportRepeatsModalProps {
  found: FoundRepeats;
  onAnswer: (choice: RepeatsChoice) => void;
}

/** Asks what to do with the recipes of a file that the list already has. Nothing is saved yet. */
function ImportRepeatsModal({ found, onAnswer }: ImportRepeatsModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  useDialogFocus(panelRef);
  const backdrop = useBackdropClose(() => onAnswer('cancel'));
  useBackStep(() => onAnswer('cancel'));

  useEffect(() => {
    // On document, as in SaveConflictDialog, so a window listener underneath does not get it too.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onAnswer('cancel');
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onAnswer]);

  const fresh = found.total - found.repeated.length;
  const { photosToAdd = 0 } = found;
  // The Enter key that picked the file may still be down when this button takes the focus.
  const first = { [INITIAL_FOCUS_ATTRIBUTE]: true, onKeyDown: ignoreHeldEnter };

  return (
    <div
      className="modal-backdrop no-print"
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-repeats-title"
      aria-describedby="import-repeats-description"
      {...backdrop}
    >
      <div ref={panelRef} className="modal-panel modal-small" tabIndex={-1}>
        <div className="modal-header">
          <div className="header-badges">
            <Upload size={20} className="accent-icon" aria-hidden="true" />
            <h2 id="import-repeats-title" className="modal-heading">
              Already in your list
            </h2>
          </div>
        </div>

        <div className="form-scroll">
          <p id="import-repeats-description" className="muted-copy" style={{ overflowWrap: 'anywhere' }}>
            {descriptionOf(found)}
          </p>

          {fresh > 0 && (
            <section className="security-card">
              <h3>Import only what is new</h3>
              <p className="muted-copy">
                Skips recipes that are exactly the same. If you changed one since the backup, the old version is added
                too.
              </p>
              {photosToAdd > 0 && (
                <p className="muted-copy">{`${missingPhotosText(photosToAdd)} ${photosToAdd === 1 ? 'It is' : 'They are'} added too.`}</p>
              )}
              <div>
                <button type="button" className="btn btn-primary" onClick={() => onAnswer('skip')} {...first}>
                  {`Import ${fresh} new recipe${fresh === 1 ? '' : 's'}`}
                </button>
              </div>
            </section>
          )}

          {fresh === 0 && photosToAdd > 0 && (
            <section className="security-card">
              <h3>{photosToAdd === 1 ? 'Add the missing photo' : 'Add the missing photos'}</h3>
              <p className="muted-copy">{missingPhotosText(photosToAdd)}</p>
              <div>
                <button type="button" className="btn btn-primary" onClick={() => onAnswer('skip')} {...first}>
                  {`Add ${photosText(photosToAdd)}`}
                </button>
              </div>
            </section>
          )}

          <section className="security-card">
            <h3>{found.repeated.length === 1 ? 'Add a copy' : 'Add copies'}</h3>
            <p className="muted-copy">{copiesText(found)}</p>
            <div>
              <button type="button" className="btn btn-secondary" onClick={() => onAnswer('copies')}>
                {found.total === 1 ? 'Import it again' : `Import all ${found.total}`}
              </button>
            </div>
          </section>

          <div>
            {fresh > 0 || photosToAdd > 0 ? (
              <button type="button" className="btn btn-secondary" onClick={() => onAnswer('cancel')}>
                Cancel
              </button>
            ) : (
              <button type="button" className="btn btn-primary" onClick={() => onAnswer('cancel')} {...first}>
                Close
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
