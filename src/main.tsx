import { StrictMode, useEffect, useRef, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { useBackStep } from './hooks/useBackStep';
import { useDialogFocus } from './hooks/useDialogFocus';
import './fonts.css';
import './styles.css';
import { reportError } from './utils/errors';
import { buildShareLink, sharedTokenFromHash } from './utils/shareLink';

// The page is chosen before App is loaded, and both are separate downloads: someone who opens a
// share link gets no MSAL, so no sign-in can start, and a normal start does not wait for the shared
// page. The cost to a normal start is that App's file is asked for once this small one has run.
const root = createRoot(document.getElementById('root')!);
const openedAsShare = sharedTokenFromHash(window.location.hash) !== null;

const render = (page: ReactNode) => root.render(<StrictMode>{page}</StrictMode>);

async function showSharedRecipe() {
  const { SharedRecipePage } = await import('./components/SharedRecipePage');
  // Read after the wait: the address may have changed to another link meanwhile.
  const token = sharedTokenFromHash(window.location.hash);
  if (token !== null) render(<SharedRecipePage token={token} />);
}

/** pasted: the token of a share link put in the address of the running app. */
async function showApp(pasted: string | null = null) {
  const { App } = await import('./App');
  // App keeps its place in the tree either way, and with it the session and any open form.
  render(
    <>
      <App />
      {pasted !== null && <PastedLinkDialog token={pasted} onClose={() => start(showApp())} />}
    </>
  );
}

function start(page: Promise<void>) {
  page.catch((err: unknown) => {
    // import() rejects when a file cannot be downloaded: no connection, or a page opened just
    // before a release that replaced its files. Loading the page again fixes both.
    reportError('Load the page', err);
    render(
      <div className="auth-page">
        <div className="empty-state" role="alert">
          <p>RecipeVault could not be loaded. Check your connection and try again.</p>
          <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      </div>
    );
  });
}

/**
 * Asks before a share link pasted into the running app is opened, and opens it in a new tab.
 * Showing the recipe here instead would lose an unsaved form.
 */
function PastedLinkDialog({ token, onClose }: { token: string; onClose: () => void }) {
  const panelRef = useRef<HTMLDivElement>(null);
  useDialogFocus(panelRef);
  useBackStep(onClose);

  useEffect(() => {
    // In the capture phase, so that this Escape closes only this dialog, whatever is open below.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="pasted-link-title">
      <div ref={panelRef} className="modal-panel modal-small" tabIndex={-1}>
        <div className="modal-header">
          <h2 id="pasted-link-title" className="modal-heading">
            Open the shared recipe?
          </h2>
        </div>
        <div className="form-scroll">
          <p className="muted-copy">It opens in a new tab. This tab stays as it is.</p>
          <div className="paste-recipe-actions">
            <a
              className="btn btn-primary"
              href={buildShareLink('', token)}
              target="_blank"
              rel="noopener"
              onClick={onClose}
            >
              Open in a new tab
            </a>
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Cancel
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// Editing the part after # does not load the page again, so it is handled here.
window.addEventListener('hashchange', () => {
  const token = sharedTokenFromHash(window.location.hash);
  if (openedAsShare) {
    if (token !== null) start(showSharedRecipe());
    // From a shared recipe to the app. There is no session to lose, and App starts afresh.
    else window.location.reload();
  } else if (token !== null) {
    // The app stays, so its address must be its own again: a reload should bring the app back.
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    start(showApp(token));
  }
});

start(openedAsShare ? showSharedRecipe() : showApp());
