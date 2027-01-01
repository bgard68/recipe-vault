import { useEffect, useId, useRef, useState } from 'react';
import type { ManageDemo } from '../hooks/useManageDemo';
import { useOwnPhoto } from '../hooks/useOwnPhoto';
import '../manageDemo.css';
import type { Publication, PublicationChoices } from '../types/publicRecipe';
import type { Recipe } from '../types/recipe';
import { isFocusLost } from '../utils/focus';
import { AskBeforeRemove } from './AskBeforeRemove';
import { DialogFrame } from './DialogFrame';

type MakePublicDialogProps = Pick<ManageDemo, 'publications' | 'window'>;

/** The window that makes one recipe public, changes what is public of it, or takes it back. */
export function MakePublicDialog({ publications, window: { recipe, ...state } }: MakePublicDialogProps) {
  if (!recipe) return null;
  return <MakePublicWindow key={recipe.id} recipe={recipe} publications={publications} state={state} />;
}

interface MakePublicWindowProps {
  recipe: Recipe;
  publications: ManageDemo['publications'];
  state: Omit<ManageDemo['window'], 'recipe'>;
}

function MakePublicWindow({ recipe, publications, state }: MakePublicWindowProps) {
  // Only the window's own action keeps it open. During another one, as "Update the demo", it just cannot send.
  const { busy, latest } = state;
  const waits = !busy && publications.busy;
  const readingAgain = latest.status === 'ready' && latest.readingAgain;
  const topRef = useRef<HTMLParagraphElement>(null);
  const failed = [latest, publications].find((one) => one.status === 'failed');
  const ready = latest.status === 'ready' && publications.status === 'ready';

  // What the title goes by. Settled by each read, not by what an action here changes: the window closes
  // after that, and must not get another title first. Until the first read it is what the page knows.
  const isPublic = publications.publications.some(({ recipeId }) => recipeId === recipe.id);
  const [read, setRead] = useState({ latest, isPublic });
  if (ready && !readingAgain && read.latest !== latest) setRead({ latest, isPublic });

  // The button just pressed may be gone or disabled now. Without this, focus would be on the page behind.
  useEffect(() => {
    if (isFocusLost()) topRef.current?.focus();
  }, [busy, ready, failed]);

  // False keeps it open for the browser's Back: what is being sent must not end unseen.
  const close = () => {
    if (busy) return false;
    state.close();
    return true;
  };

  let status = '';
  if (busy) status = 'Saving…';
  else if (readingAgain) status = 'Reading your recipe again…';
  else if (!ready && !failed) status = 'Checking what is public now…';
  else if (waits) status = 'Another update is running. You can go on when it is done.';

  return (
    <DialogFrame title={read.isPublic ? 'Public recipe options' : 'Make recipe public'} onClose={close}>
      <p ref={topRef} tabIndex={-1} className="publish-title">
        {recipe.title}
      </p>
      {ready && (
        <PublishForm
          recipe={recipe}
          publication={publications.publications.find(({ recipeId }) => recipeId === recipe.id)}
          full={publications.status === 'ready' && publications.publications.length >= publications.limit}
          busy={busy}
          cannotSend={busy || waits || readingAgain}
          onCancel={close}
          onPublish={state.publish}
          onRemove={state.remove}
        />
      )}
      {/* Always in the page, or a screen reader may miss its text. */}
      <p className="muted-copy publish-status" role="status">
        {status}
      </p>
      {(state.problem || failed) && (
        <div className="form-error" role="alert">
          {state.problem ?? (failed?.status === 'failed' && failed.problem)}
        </div>
      )}
      {failed && (
        <div className="publish-actions">
          <button type="button" className="btn btn-secondary" onClick={close}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={state.tryAgain}>
            Try again
          </button>
        </div>
      )}
    </DialogFrame>
  );
}

interface PublishFormProps {
  recipe: Recipe;
  /** What is public of it now; undefined when nothing is. */
  publication: Publication | undefined;
  /** No other recipe can be public. */
  full: boolean;
  busy: boolean;
  /** Also while another action runs, or what is shown here is being read again. */
  cannotSend: boolean;
  onCancel: () => void;
  onPublish: (recipe: Recipe, choices: PublicationChoices, isPublic: boolean) => Promise<void>;
  onRemove: (publication: Publication) => Promise<void>;
}

/**
 * The boxes start as the recipe is public now, or with only the demo ticked. Notes or a photo that are
 * not what is public now start unticked: to make those public is a choice for after seeing them.
 */
function PublishForm({ recipe, publication, full, busy, cannotSend, onCancel, onPublish, onRemove }: PublishFormProps) {
  const id = useId();
  const isPublic = publication !== undefined;
  const [inDemo, setInDemo] = useState(publication?.inDemo ?? true);
  const [forNewAccounts, setForNewAccounts] = useState(publication?.forNewAccounts ?? false);
  // What was ticked, not only that it was: once the recipe has another photo or other notes, those were
  // not what the owner saw, and the box is empty again.
  const [tickedNotes, setTickedNotes] = useState(
    publication?.includesNotes && !publication.notesChanged ? recipe.notes : null
  );
  const [tickedPhoto, setTickedPhoto] = useState(
    publication?.photo === recipe.photo && !publication?.photoChanged ? recipe.photo : undefined
  );
  const [asking, setAsking] = useState(false);
  const { own, onOwnError } = useOwnPhoto(recipe);

  const hasNotes = recipe.notes.trim() !== '';
  const includeNotes = hasNotes && tickedNotes === recipe.notes;
  const wantsPhoto = recipe.photo !== undefined && tickedPhoto === recipe.photo;
  // Only a photo that is on screen is sent.
  const photo = wantsPhoto && own.status === 'shown' ? (recipe.photo ?? null) : null;
  const waitsForPhoto = wantsPhoto && own.status === 'loading';
  const nowhere = !inDemo && !forNewAccounts;
  const noRoom = full && !isPublic;

  const send = () => {
    const notes = includeNotes ? recipe.notes : null;
    void onPublish(recipe, { inDemo, forNewAccounts, notes, photo }, isPublic);
  };
  const cancelButton = (
    <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={busy}>
      Cancel
    </button>
  );
  const sendButton = (
    <button
      type="button"
      className="btn btn-primary"
      onClick={send}
      disabled={cannotSend || nowhere || noRoom || waitsForPhoto}
    >
      {isPublic ? 'Update' : 'Make public'}
    </button>
  );

  return (
    <>
      <fieldset className="publish-choices" disabled={busy}>
        <legend className="sr-only">Where to show it, and what to include</legend>
        <label className="checkbox-inline">
          <input type="checkbox" checked={inDemo} onChange={(e) => setInDemo(e.target.checked)} />
          Show it in the demo
        </label>
        <label className="checkbox-inline">
          <input type="checkbox" checked={forNewAccounts} onChange={(e) => setForNewAccounts(e.target.checked)} />
          Give it to new accounts
        </label>
        {(recipe.photo || hasNotes) && <hr />}
        {recipe.photo && (
          <>
            <label className="checkbox-inline">
              <input
                type="checkbox"
                checked={wantsPhoto && own.status !== 'failed'}
                disabled={own.status !== 'shown'}
                aria-describedby={`${id}-photo`}
                onChange={(e) => setTickedPhoto(e.target.checked ? recipe.photo : undefined)}
              />
              Include my photo
            </label>
            <div id={`${id}-photo`} className="publish-photo">
              {publication?.photo && publication.photoChanged && (
                <p className="muted-copy">Your photo changed since you made it public. Tick the box to show this one.</p>
              )}
              {own.status === 'shown' && <img src={own.url} alt="Your photo of this recipe" onError={onOwnError} />}
              {own.status === 'loading' && <p className="muted-copy">Loading your photo…</p>}
              {own.status === 'failed' && (
                <p className="muted-copy">
                  Your photo can&apos;t be shown right now, so it can&apos;t be made public.
                  {publication?.photo && ' If you update now, the public recipe will have no photo.'}
                </p>
              )}
            </div>
          </>
        )}
        {hasNotes && (
          <>
            <label className="checkbox-inline">
              <input
                type="checkbox"
                checked={includeNotes}
                aria-describedby={`${id}-notes-changed ${id}-notes`}
                onChange={(e) => setTickedNotes(e.target.checked ? recipe.notes : null)}
              />
              Include my notes
            </label>
            {publication?.includesNotes && publication.notesChanged && (
              <p id={`${id}-notes-changed`} className="muted-copy">
                Your notes changed since you made them public. Tick the box to show these.
              </p>
            )}
            <p id={`${id}-notes`} className="publish-notes">
              {recipe.notes}
            </p>
          </>
        )}
      </fieldset>
      <p className="publish-notice">
        {isPublic
          ? 'This recipe is public. Anyone can see it, without signing in.'
          : 'Anyone will be able to see this recipe, without signing in.'}
      </p>
      {nowhere && (
        <p className="muted-copy">
          Tick the demo or new accounts first.{isPublic && ' To take the recipe back, press Remove.'}
        </p>
      )}
      {noRoom && <p className="muted-copy">No more recipes can be public. Remove one under Manage demo first.</p>}
      {publication ? (
        <AskBeforeRemove
          publication={publication}
          busy={cannotSend}
          asking={asking}
          onAsk={setAsking}
          onRemove={() => void onRemove(publication)}
        >
          {(removeButton) => (
            <div className="publish-actions">
              {cancelButton}
              <button {...removeButton} className="btn btn-danger-outline">
                Remove
              </button>
              {sendButton}
            </div>
          )}
        </AskBeforeRemove>
      ) : (
        <div className="publish-actions">
          {cancelButton}
          {sendButton}
        </div>
      )}
    </>
  );
}
