import { Check } from 'lucide-react';
import type { ReactNode } from 'react';
import type { FindTarget } from '../hooks/useFocusAfter';
import type { ManageDemo } from '../hooks/useManageDemo';
import type { Publication } from '../types/publicRecipe';
import type { Recipe } from '../types/recipe';
import {
  lookFirstText,
  NOTHING_WAITING,
  partlyText,
  updatedText,
  updateHint,
  waitingText,
} from '../utils/demoPanelText';
import { PublicCover } from './PublicCover';
import { PUBLIC_HEADING_ID } from './PublicRecipesSection';

const HEADING_ID = 'md-panel';

type CategoryOf = (recipeId: string) => Recipe['category'];

interface DemoUpdatePanelProps {
  manage: ManageDemo;
  categoryOf: CategoryOf;
  /** See PublicRecipesSection. */
  onStart: (find: FindTarget) => void;
}

/** What the owner has changed that is not public yet, and the button that makes it so. */
export function DemoUpdatePanel({ manage, categoryOf, onStart }: DemoUpdatePanelProps) {
  const { publications, page } = manage;
  const { update } = page;
  // With nothing public there is nothing to say, unless it is about an update.
  if (publications.status !== 'ready') return null;
  if (publications.publications.length === 0 && !publications.progress && !update) return null;

  const { progress } = publications;
  const result = update?.outcome === 'done' ? update : null;
  const changed = publications.publications.filter((one) => one.changed);
  const mustLook = (one: Publication) => publications.mustBeOpened(one) || result?.outdated.has(one.recipeId) === true;
  const toLook = changed.filter(mustLook);
  const toSend = changed.filter((one) => !mustLook(one));
  const failed = toSend.filter(({ recipeId }) => result?.failures.has(recipeId));
  const isDone = result !== null && result.updated.length > 0 && toSend.length === 0;

  const findHeading = () => document.getElementById(HEADING_ID) ?? document.getElementById(PUBLIC_HEADING_ID);
  const press = () => {
    onStart(findHeading);
    void page.updateDemo();
  };
  const look = (one: Publication) => {
    onStart(findHeading);
    manage.openWindow(one.recipeId);
  };

  let text: { heading?: string; detail: ReactNode };
  if (progress) {
    // Only the start is announced, not every recipe.
    const now = progress.total > 0 && `${progress.done + 1} of ${progress.total}: ${progress.title}`;
    text = { heading: 'Updating the demo', detail: now && <span aria-hidden="true">{now}</span> };
  } else if (isDone) text = updatedText(result.updated);
  else if (update?.outcome === 'notRead') text = { heading: 'The demo is not updated', detail: update.problem };
  else if (failed.length > 0) text = partlyText(result?.updated.length ?? 0, failed);
  else if (changed.length > 0) text = waitingText(changed);
  else text = { detail: NOTHING_WAITING };
  const isFine = !progress && (isDone || changed.length === 0);

  return (
    <>
      <section className={`md-panel ${isFine ? 'is-fine' : 'is-waiting'}`} aria-labelledby={text.heading && HEADING_ID}>
        {isFine && (
          <span className="md-tick">
            <Check size={20} aria-hidden="true" />
          </span>
        )}
        {/* The same element in every state, or a screen reader may miss its text. */}
        <div key="text" className="md-panel-text" role="status">
          {text.heading && (
            <h3 id={HEADING_ID} tabIndex={-1}>
              {text.heading}
            </h3>
          )}
          <p>{text.detail}</p>
        </div>
        {progress && (
          <>
            <div className="md-bar" aria-hidden="true">
              <span style={{ width: `${progress.total > 0 ? (100 * (progress.done + 1)) / progress.total : 0}%` }} />
            </div>
            <div className="md-panel-go">
              <button type="button" className="btn btn-primary" disabled>
                Updating…
              </button>
            </div>
          </>
        )}
        {!progress && toSend.length > 0 && (
          <>
            <ul>
              {toSend.map((one) => (
                <li key={one.recipeId}>
                  <PublicCover category={categoryOf(one.recipeId)} photo={one.photo} className="md-thumb md-small" />
                  <span className="md-wait-text">
                    <strong>{one.title}</strong>
                    {result?.failures.has(one.recipeId) && (
                      <span className="md-bad">{result.failures.get(one.recipeId)}</span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
            <div className="md-panel-go">
              <button type="button" className="btn btn-primary" onClick={press} disabled={publications.busy}>
                Update the demo
              </button>
              {failed.length === 0 && <p>{updateHint(toSend)}</p>}
            </div>
          </>
        )}
        {!progress && !isDone && (
          <LookRows waiting={toLook} isOnly={toSend.length === 0} categoryOf={categoryOf} onLook={look} />
        )}
      </section>
      {isDone && toLook.length > 0 && (
        <section className="md-panel is-waiting" aria-labelledby="md-panel-look">
          <div className="md-panel-text">
            <h3 id="md-panel-look">{waitingText(toLook).heading}</h3>
            <p>{waitingText(toLook).detail}</p>
          </div>
          <LookRows waiting={toLook} isOnly categoryOf={categoryOf} onLook={look} />
        </section>
      )}
    </>
  );
}

interface LookRowsProps {
  waiting: readonly Publication[];
  /** Nothing else waits, so Look is the main button. */
  isOnly: boolean;
  categoryOf: CategoryOf;
  onLook: (publication: Publication) => void;
}

/** Those the button leaves alone, because updating them would make notes or a photo public unseen. */
function LookRows({ waiting, isOnly, categoryOf, onLook }: LookRowsProps) {
  return waiting.map((one, index) => (
    <div key={one.recipeId} className={`md-look-row${isOnly && index === 0 ? ' is-only' : ''}`}>
      <PublicCover category={categoryOf(one.recipeId)} photo={one.photo} className="md-thumb md-small" />
      <span className="md-wait-text">
        <strong>{one.title}</strong>
        {lookFirstText(one)}
      </span>
      <button
        type="button"
        className={`btn ${isOnly ? 'btn-primary' : 'btn-secondary small'}`}
        aria-label={`Look at ${one.title}`}
        onClick={() => onLook(one)}
      >
        Look
      </button>
    </div>
  ));
}
