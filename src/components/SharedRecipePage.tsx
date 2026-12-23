import { ChefHat, Clock, ExternalLink, Image, Minus, Plus, Printer, Users } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useScreenOn } from '../hooks/useScreenOn';
import { useSharedRecipe, type SharedRecipeState } from '../hooks/useSharedRecipe';
import '../share.css';
import type { SharedRecipe } from '../types/kitchen';
import { formatMinutes, safeExternalUrl } from '../utils/format';
import { buildReportLink, buildShareLink } from '../utils/shareLink';
import { DirectionsList } from './DirectionsList';
import { IngredientChecklist } from './IngredientChecklist';
import { LegalLinks } from './LegalLinks';

/**
 * The page behind a share link. No sign-in, no MSAL, and nothing stored in the browser.
 *
 * The link stays in the address bar, so reloading or bookmarking the page works. Taking it out
 * would protect little: whoever opened it already has it in a message, and the browser recorded
 * the visit when the page opened. On a shared computer it stays in the history, like any address;
 * it gives read access to this one recipe, until its owner turns sharing off.
 */
export function SharedRecipePage({ token }: { token: string }) {
  // Another link starts afresh: its recipe, servings and ticks are its own.
  return <SharedRecipeView key={token} token={token} />;
}

/** Follows the device's light or dark setting. The app's own choice is in storage, left alone here. */
function useDeviceTheme() {
  useLayoutEffect(() => {
    const dark = window.matchMedia('(prefers-color-scheme: dark)');
    const root = document.documentElement;
    const apply = () => {
      root.dataset.theme = dark.matches ? 'dark' : 'light';
    };
    apply();
    dark.addEventListener('change', apply);
    return () => {
      dark.removeEventListener('change', apply);
      delete root.dataset.theme;
    };
  }, []);
}

/** A shared recipe is for the people it was sent to, not for search engines. */
function useNoIndex() {
  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex';
    document.head.append(meta);
    return () => meta.remove();
  }, []);
}

/** A layout effect, so that the tab never has the old name while the page shows the new recipe. */
function useTitle(title: string) {
  useLayoutEffect(() => {
    const before = document.title;
    document.title = title;
    return () => {
      document.title = before;
    };
  }, [title]);
}

function statusText(state: SharedRecipeState, slow: boolean): string {
  if (state.kind === 'found') return `Recipe loaded: ${state.recipe.title}`;
  if (state.kind !== 'loading') return '';
  return slow
    ? 'Waking up the recipe service. After a quiet spell this can take up to a minute and a half.'
    : 'Loading the recipe…';
}

function SharedRecipeView({ token }: { token: string }) {
  const { state, slow, retry } = useSharedRecipe(token);
  const mainRef = useRef<HTMLElement>(null);
  useDeviceTheme();
  useNoIndex();
  useTitle(state.kind === 'found' ? `${state.recipe.title} - RecipeVault` : 'Shared recipe - RecipeVault');

  const tryAgain = () => {
    retry();
    // The button goes away, and focus with it.
    mainRef.current?.focus();
  };

  return (
    <div className="app-shell shared-page">
      <header className="top-nav no-print">
        <div className="nav-inner">
          <a href="/" className="btn btn-secondary">
            <ChefHat size={18} aria-hidden="true" />
            Open RecipeVault
          </a>
        </div>
      </header>

      <main ref={mainRef} className="main-content shared-main" tabIndex={-1}>
        <h1 className="shared-heading no-print">A recipe shared with you</h1>
        <p role="status" className={state.kind === 'loading' ? 'muted-copy' : 'sr-only no-print'}>
          {statusText(state, slow)}
        </p>
        {state.kind === 'found' && (
          <>
            <SharedRecipeCard recipe={state.recipe} />
            <div className="shared-origin">
              <p>Written by a RecipeVault user. RecipeVault has not checked it.</p>
              <p className="no-print">
                <a
                  className="text-link"
                  href={buildReportLink(
                    state.reportEmail,
                    state.recipe.title,
                    buildShareLink(window.location.origin, token)
                  )}
                >
                  Report this recipe
                </a>
              </p>
              <p className="no-print">(opens an email that includes the link to this page)</p>
            </div>
          </>
        )}
        {state.kind === 'gone' && (
          <p role="alert" className="shared-message">
            This link does not work. It may have been turned off. Part of it may also be missing. Ask the person who
            sent it for a new one.
          </p>
        )}
        {/* No "Try again" button: until the limit resets it would only fail again. */}
        {state.kind === 'used-up' && (
          <p role="alert" className="shared-message">
            Shared recipes have reached their daily limit. This link may still work. Please try again later: the limit
            resets within 24 hours.
          </p>
        )}
        {(state.kind === 'busy' || state.kind === 'failed') && (
          <>
            <p role="alert" className="shared-message">
              {state.kind === 'busy'
                ? 'There are too many requests right now. Wait a minute, then try again.'
                : 'We could not load this recipe. The link may still work. Check your connection and try again.'}
            </p>
            <button type="button" className="btn btn-primary" onClick={tryAgain}>
              Try again
            </button>
          </>
        )}
      </main>

      <footer className="app-footer no-print">
        <p>
          <LegalLinks />
        </p>
      </footer>
    </div>
  );
}

/**
 * The photo, asked for only after a click: loading it tells the site it is on, which the recipe's
 * author chose, that somebody opened the link, and from which address.
 */
function SharedPhoto({ url, title }: { url: string; title: string }) {
  const [state, setState] = useState<'hidden' | 'shown' | 'broken'>('hidden');
  const frameRef = useRef<HTMLDivElement>(null);

  // The button just pressed is gone, so focus goes to what replaced it.
  useEffect(() => {
    if (state === 'shown') frameRef.current?.focus();
  }, [state]);

  if (state === 'hidden') {
    return (
      <div className="shared-photo no-print">
        <button type="button" className="btn btn-secondary" onClick={() => setState('shown')}>
          <Image size={16} aria-hidden="true" />
          Show photo
        </button>
        <span className="muted-copy">The photo is loaded from {new URL(url).host}, which then sees your visit.</span>
      </div>
    );
  }
  return (
    <div ref={frameRef} className="detail-hero-wrap" tabIndex={-1}>
      {state === 'shown' ? (
        <img
          src={url}
          alt={title}
          className="detail-hero-img"
          referrerPolicy="no-referrer"
          onError={() => setState('broken')}
        />
      ) : (
        <p role="alert" className="muted-copy no-print">
          The photo could not be loaded.
        </p>
      )}
    </div>
  );
}

function TimeStat({ label, minutes }: { label: string; minutes: number }) {
  return (
    <div className="stat-box">
      <Clock size={16} aria-hidden="true" />
      <div>
        <span className="stat-label">{label}</span>
        <strong>{formatMinutes(minutes)}</strong>
      </div>
    </div>
  );
}

function ServingsStat({ servings, onChange }: { servings: number; onChange: (servings: number) => void }) {
  return (
    <div className="stat-box">
      <Users size={16} aria-hidden="true" />
      <div>
        <span className="stat-label">Servings</span>
        <div className="scaler-controls">
          <button
            type="button"
            className="scaler-btn no-print"
            aria-label="Decrease servings"
            onClick={() => onChange(Math.max(1, servings - 1))}
          >
            <Minus size={12} />
          </button>
          <strong aria-live="polite">{servings}</strong>
          <button
            type="button"
            className="scaler-btn no-print"
            aria-label="Increase servings"
            onClick={() => onChange(Math.min(100, servings + 1))}
          >
            <Plus size={12} />
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * The recipe, read only. RecipeDetailIntro is not used for its top: that has the owner's rating,
 * and loads the photo at once.
 */
function SharedRecipeCard({ recipe }: { recipe: SharedRecipe }) {
  const [servings, setServings] = useState(recipe.servings);
  useScreenOn();
  const photo = safeExternalUrl(recipe.imageUrl);
  const source = safeExternalUrl(recipe.sourceUrl);

  return (
    <article className="shared-card">
      {photo && <SharedPhoto url={photo} title={recipe.title} />}
      <div>
        <h2 className="detail-title">{recipe.title}</h2>
        {recipe.description && <p className="detail-description">{recipe.description}</p>}
        <div className="shared-meta">
          <span className="category-pill inline">{recipe.category}</span>
          <span className="difficulty-chip shared-difficulty">{recipe.difficulty}</span>
          <button type="button" className="btn btn-secondary no-print" onClick={() => window.print()}>
            <Printer size={16} aria-hidden="true" />
            Print recipe
          </button>
          {source && (
            <a href={source} target="_blank" rel="noopener noreferrer nofollow" className="text-link">
              Original source: {new URL(source).host} <ExternalLink size={14} aria-hidden="true" />
            </a>
          )}
        </div>
        <div className="detail-stats">
          <TimeStat label="Prep" minutes={recipe.prepTime} />
          <TimeStat label="Cook" minutes={recipe.cookTime} />
          <TimeStat label="Total" minutes={recipe.prepTime + recipe.cookTime} />
          <ServingsStat servings={servings} onChange={setServings} />
        </div>
        {recipe.tags.length > 0 && (
          <div className="tag-row shared-tags">
            {recipe.tags.map((tag) => (
              <span key={tag} className="tag-chip">
                #{tag}
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="detail-columns">
        <IngredientChecklist
          recipeId="shared"
          ingredients={recipe.ingredients}
          recipeServings={recipe.servings}
          servings={servings}
          onResetServings={() => setServings(recipe.servings)}
        />
        <DirectionsList
          recipeId="shared"
          recipeServings={recipe.servings}
          servings={servings}
          steps={recipe.steps}
          notes=""
        />
      </div>
    </article>
  );
}
