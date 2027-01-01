import { useEffect, useId, useRef, useState } from 'react';
import type { LatestRecipe } from '../hooks/useIncludeQuestion';
import { useOwnPhoto } from '../hooks/useOwnPhoto';
import '../manageDemo.css';
import type { Publication } from '../types/publicRecipe';
import type { Recipe } from '../types/recipe';
import { questionFor, type OwnParts, type StandsFor, type Ticked } from '../utils/demoRows';
import { includeText, type IncludePurpose } from '../utils/demoRowText';
import { isFocusLost } from '../utils/focus';
import { DialogFrame } from './DialogFrame';

interface IncludeDialogProps {
  recipe: Recipe;
  purpose: IncludePurpose;
  /** What is public of it now. */
  publication: Publication | undefined;
  /** The app's recipe that it stands for. */
  standsFor: StandsFor | null;
  latest: LatestRecipe;
  /** The answer is being sent. */
  busy: boolean;
  /** Another action runs, so nothing can be sent. */
  waits: boolean;
  /** Why the answer was not saved. */
  problem: string | null;
  onAnswer: (ticked: Ticked) => void;
  onClose: () => void;
  onTryAgain: () => void;
}

/** Asks which of the notes and the photo anyone may see, before a recipe with either goes in the demo. */
export function IncludeDialog(props: IncludeDialogProps) {
  const { recipe, purpose, publication, standsFor, latest, busy, waits, problem, onAnswer, onClose, onTryAgain } = props;
  const topRef = useRef<HTMLDivElement>(null);
  const isReady = latest.status === 'ready';
  const readingAgain = isReady && latest.readingAgain;
  const { place, parts } = questionFor(purpose, recipe, standsFor, publication);
  // Settled by each read, not by what the answer changes: the window closes after that, and must not get
  // another title first.
  const [read, setRead] = useState({ latest, place });
  if (isReady && !readingAgain && read.latest !== latest) setRead({ latest, place });
  const text = includeText(purpose, read.place, recipe.title);

  // The button just pressed may be gone or disabled now. Without this, focus would be on the page behind.
  useEffect(() => {
    if (isFocusLost()) topRef.current?.focus();
  }, [busy, latest.status]);

  // False keeps it open for the browser's Back: what is being sent must not end unseen.
  const close = () => {
    if (busy) return false;
    onClose();
    return true;
  };

  let status = '';
  if (busy) status = 'Saving…';
  else if (readingAgain) status = 'Reading your recipe again…';
  else if (latest.status === 'loading') status = 'Loading…';
  else if (waits) status = 'Another update is running. You can go on when it is done.';
  const alert = problem ?? (latest.status === 'failed' ? latest.problem : null);

  return (
    <DialogFrame title={text.heading} onClose={close} panelClassName="include-panel">
      <div ref={topRef} tabIndex={-1} className="include-body">
        {isReady && (
          <IncludeForm
            key={recipe.id}
            recipe={recipe}
            parts={parts}
            sendLabel={text.send}
            busy={busy}
            cannotSend={busy || waits || readingAgain}
            onCancel={close}
            onSend={onAnswer}
          />
        )}
      </div>
      {/* Always in the page, or a screen reader may miss its text. */}
      <p className="muted-copy publish-status" role="status">
        {status}
      </p>
      {alert && (
        <div className="form-error" role="alert">
          {alert}
        </div>
      )}
      {latest.status === 'failed' && (
        <div className="publish-actions">
          <button type="button" className="btn btn-secondary" onClick={close}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={onTryAgain}>
            Try again
          </button>
        </div>
      )}
    </DialogFrame>
  );
}

interface IncludeFormProps {
  recipe: Recipe;
  parts: OwnParts;
  sendLabel: string;
  busy: boolean;
  /** Also while another action runs, or what is shown here is being read again. */
  cannotSend: boolean;
  onCancel: () => void;
  onSend: (ticked: Ticked) => void;
}

/** A box starts ticked only for exactly what the demo shows now. The rest is a choice for after seeing it. */
function IncludeForm({ recipe, parts, sendLabel, busy, cannotSend, onCancel, onSend }: IncludeFormProps) {
  const id = useId();
  // What was ticked, not only that it was: once the recipe has another photo or other notes, those were
  // not what the owner saw, and the box is empty again.
  const [tickedNotes, setTickedNotes] = useState(parts.notes === 'shown' ? recipe.notes : null);
  const [tickedPhoto, setTickedPhoto] = useState(parts.photo === 'shown' ? recipe.photo : undefined);
  const asksPhoto = parts.photo !== 'none';
  const asksNotes = parts.notes !== 'none';
  const { own, onOwnError } = useOwnPhoto({ id: recipe.id, photo: asksPhoto ? recipe.photo : undefined });

  const includeNotes = asksNotes && tickedNotes === recipe.notes;
  const wantsPhoto = asksPhoto && tickedPhoto === recipe.photo;
  // Only a photo that is on screen is sent.
  const photo = wantsPhoto && own.status === 'shown' ? (recipe.photo ?? null) : null;
  const waitsForPhoto = wantsPhoto && own.status === 'loading';

  const send = () => onSend({ notes: includeNotes ? recipe.notes : null, photo });

  return (
    <>
      {(asksPhoto || asksNotes) && (
        <fieldset className="publish-choices" disabled={busy}>
          <legend className="sr-only">What to show with the recipe</legend>
          {asksPhoto && (
            <>
              <label className="checkbox-inline">
                <input
                  type="checkbox"
                  checked={wantsPhoto && own.status !== 'failed'}
                  disabled={own.status !== 'shown'}
                  aria-describedby={`${id}-photo`}
                  onChange={(e) => setTickedPhoto(e.target.checked ? recipe.photo : undefined)}
                />
                Show my photo
              </label>
              <div id={`${id}-photo`} className="publish-photo">
                {parts.photo === 'changed' && (
                  <p className="muted-copy">Your photo changed. Tick the box to show this one.</p>
                )}
                {own.status === 'shown' && <img src={own.url} alt="Your photo of this recipe" onError={onOwnError} />}
                {own.status === 'loading' && <p className="muted-copy">Loading your photo…</p>}
                {own.status === 'failed' && (
                  <p className="muted-copy">Your photo could not be loaded, so it is left out.</p>
                )}
              </div>
            </>
          )}
          {asksNotes && (
            <>
              <label className="checkbox-inline">
                <input
                  type="checkbox"
                  checked={includeNotes}
                  aria-describedby={`${id}-notes-changed ${id}-notes`}
                  onChange={(e) => setTickedNotes(e.target.checked ? recipe.notes : null)}
                />
                Show my notes
              </label>
              {parts.notes === 'changed' && (
                <p id={`${id}-notes-changed`} className="muted-copy">
                  Your notes changed. Tick the box to show these.
                </p>
              )}
              <p id={`${id}-notes`} className="publish-notes">
                {recipe.notes}
              </p>
            </>
          )}
        </fieldset>
      )}
      <p className="publish-notice">Anyone can see it, without signing in.</p>
      <div className="publish-actions">
        <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary" onClick={send} disabled={cannotSend || waitsForPhoto}>
          {sendLabel}
        </button>
      </div>
    </>
  );
}
