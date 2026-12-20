import {
  ChefHat,
  Cloud,
  Download,
  Heart,
  LogOut,
  Moon,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  Sun,
  Upload,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { initializeAuth, signOut } from './api/authApi';
import {
  createRecipe,
  deleteRecipe,
  importRecipes,
  loadRecipes,
  restoreSampleRecipes,
  updateRecipe,
} from './api/recipesApi';
import { canonicalSampleId, type SampleRestoreMode } from './api/sampleRestore';
import { AuthScreen } from './components/AuthScreen';
import { RecipeCard } from './components/RecipeCard';
import { RecipeDetailModal } from './components/RecipeDetailModal';
import { RecipeFormModal } from './components/RecipeFormModal';
import { RestoreSamplesModal } from './components/RestoreSamplesModal';
import { SecurityModal } from './components/SecurityModal';
import { errorMessage, isDomException, isSessionExpired, reportError } from './utils/errors';
import {
  RECIPE_CATEGORIES,
  type AuthSessionState,
  type Recipe,
  type RecipeCategory,
  type RecipeInput,
  type SortOption,
  type StorageMode,
} from './types/recipe';

const STORAGE_LABELS: Record<StorageMode, string> = {
  cosmos: 'Azure Cosmos DB (Free Tier)',
  'local-file': 'Local API',
  'browser-local': 'Local Browser Mode',
};

const THEME_KEY = 'recipe-vault.theme';

// The theme is a convenience. When the browser blocks storage (SecurityError, some private
// modes) or it is full (QuotaExceededError), the app must still start: the theme just isn't
// remembered. Before, the blocked read threw during the first render and left a blank page.
// Any other error is a bug and is rethrown.
function readSavedTheme(): string | null {
  try {
    return localStorage.getItem(THEME_KEY);
  } catch (err) {
    if (!isDomException(err, 'SecurityError')) throw err;
    return null;
  }
}

function saveTheme(theme: string): void {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch (err) {
    if (!isDomException(err, 'SecurityError', 'QuotaExceededError')) throw err;
  }
}

export function App() {
  const [authReady, setAuthReady] = useState(false);
  // After a quiet spell the API can take a minute or more to start, and the first check waits
  // for it; after a few seconds, say why instead of leaving "Checking session" unexplained.
  const [slowStart, setSlowStart] = useState(false);
  useEffect(() => {
    if (authReady) return;
    const timer = setTimeout(() => setSlowStart(true), 5000);
    return () => clearTimeout(timer);
  }, [authReady]);
  const [session, setSession] = useState<AuthSessionState | null>(null);
  const [alertMessage, setAlertMessage] = useState<string | null>(null);
  const [showSecurity, setShowSecurity] = useState(false);

  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [loading, setLoading] = useState(true);
  const [storageMode, setStorageMode] = useState<StorageMode>('browser-local');

  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<'All' | RecipeCategory>('All');
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [sortBy, setSortBy] = useState<SortOption>('updated');
  const [theme, setTheme] = useState<'light' | 'dark'>(() => (readSavedTheme() === 'dark' ? 'dark' : 'light'));

  const [selectedRecipe, setSelectedRecipe] = useState<Recipe | null>(null);
  const [editingRecipe, setEditingRecipe] = useState<Recipe | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [showRestoreSamples, setShowRestoreSamples] = useState(false);
  const [restoringSamples, setRestoringSamples] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  const [loadError, setLoadError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const favoritesInFlight = useRef(new Set<string>());
  const ratingsInFlight = useRef(new Set<string>());
  const duplicatesInFlight = useRef(new Set<string>());
  const importInFlight = useRef(false);

  // Bumped on every sign-in and sign-out. A request captures it when it starts and drops its
  // result if it changed meanwhile, so a late reply for the previous session (possibly another
  // person on a shared device) can never land in the current one.
  const sessionGen = useRef(0);
  // Bumped on every recipe load, so only the newest load updates the list.
  const loadSeq = useRef(0);

  const changeSession = useCallback((next: AuthSessionState | null) => {
    sessionGen.current += 1;
    setSession(next);
  }, []);

  /** Returns a check that is true while the session that was current when it was called still is. */
  const captureSession = () => {
    const gen = sessionGen.current;
    return () => gen === sessionGen.current;
  };

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    saveTheme(theme);
  }, [theme]);

  useEffect(() => {
    let active = true;
    initializeAuth()
      .then((res) => {
        if (!active) return;
        setStorageMode(res.storage);
        changeSession(res.session);
        setAuthReady(true);
      })
      .catch((err) => {
        if (!active) return;
        reportError('Initialize sign-in', err);
        setAlertMessage(errorMessage(err, 'Could not initialize sign-in.'));
        setAuthReady(true);
      });
    return () => {
      active = false;
    };
  }, [changeSession]);

  const fetchUserRecipes = useCallback(
    async (mode: StorageMode) => {
      const seq = ++loadSeq.current;
      const gen = sessionGen.current;
      const isCurrent = () => seq === loadSeq.current && gen === sessionGen.current;
      setLoading(true);
      setLoadError(null);
      try {
        const res = await loadRecipes(mode);
        if (!isCurrent()) return;
        setRecipes(res.recipes);
        setStorageMode(res.storage);
      } catch (err) {
        reportError('Load recipes', err);
        if (!isCurrent()) return;
        if (isSessionExpired(err)) {
          // Only a 401 means the sign-in is no longer valid.
          changeSession(null);
          setRecipes([]);
          setAlertMessage('Your session expired. Please sign in again.');
        } else {
          // A 500, a timeout or the network says nothing about the session: stay signed in
          // and offer a retry.
          setLoadError(errorMessage(err, 'Could not load your recipes.'));
        }
      } finally {
        if (isCurrent()) setLoading(false);
      }
    },
    [changeSession]
  );

  useEffect(() => {
    if (!authReady) return;
    if (!session) {
      setRecipes([]);
      setLoading(false);
      return;
    }
    // fetchUserRecipes catches and reports every error itself.
    void fetchUserRecipes(session.storage);
  }, [authReady, session?.userId, session?.storage, fetchUserRecipes]);

  const showToast = (message: string) => {
    setToast(message);
    window.setTimeout(() => {
      setToast((prev) => (prev === message ? null : prev));
    }, 3200);
  };

  const handleAuthenticated = (nextSession: AuthSessionState) => {
    setAlertMessage(null);
    setStorageMode(nextSession.storage);
    changeSession(nextSession);
    showToast(`Welcome, ${nextSession.displayName}`);
  };

  const handleSignOut = async () => {
    setSelectedRecipe(null);
    setEditingRecipe(null);
    setShowForm(false);
    setShowSecurity(false);
    setShowRestoreSamples(false);
    setRecipes([]);
    setLoadError(null);
    changeSession(null);
    try {
      await signOut();
    } catch (err) {
      // The local session is already cleared above; tell the user the Entra sign-out
      // itself did not complete, so they know their Microsoft session may still be open.
      reportError('Sign out', err);
      showToast(errorMessage(err, 'Could not finish signing out of Microsoft Entra'));
    }
  };

  const filteredRecipes = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = recipes.filter((r) => {
      if (category !== 'All' && r.category !== category) return false;
      if (favoritesOnly && !r.favorite) return false;
      if (!q) return true;
      return (
        r.title.toLowerCase().includes(q) ||
        r.description.toLowerCase().includes(q) ||
        r.tags.some((t) => t.toLowerCase().includes(q)) ||
        r.ingredients.some((i) => i.item.toLowerCase().includes(q))
      );
    });

    return [...list].sort((a, b) => {
      switch (sortBy) {
        case 'title':
          return a.title.localeCompare(b.title);
        case 'quickest':
          return a.prepTime + a.cookTime - (b.prepTime + b.cookTime);
        case 'rating':
          return b.rating - a.rating || b.updatedAt.localeCompare(a.updatedAt);
        case 'updated':
        default:
          return b.updatedAt.localeCompare(a.updatedAt);
      }
    });
  }, [recipes, search, category, favoritesOnly, sortBy]);

  const favoriteCount = useMemo(
    () => recipes.filter((r) => r.favorite).length,
    [recipes]
  );

  const handleSave = async (input: RecipeInput) => {
    const isCurrent = captureSession();
    setSaving(true);
    try {
      if (editingRecipe) {
        const updated = await updateRecipe(editingRecipe.id, input, editingRecipe, storageMode);
        if (!isCurrent()) return;
        setRecipes((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
        setSelectedRecipe(updated);
        showToast('Recipe updated');
      } else {
        const created = await createRecipe(input, storageMode);
        if (!isCurrent()) return;
        setRecipes((prev) => [created, ...prev]);
        showToast('Recipe saved');
      }
      setShowForm(false);
      setEditingRecipe(null);
    } finally {
      setSaving(false);
    }
  };

  // These handlers run from click events, so a rejected promise would otherwise vanish as an
  // unhandled rejection and the user would never learn that the change was not saved. They are
  // the UI boundary, so they catch everything: nothing is swallowed, every error is logged with
  // reportError and its message shown in a toast.
  const handleToggleFavorite = async (recipe: Recipe) => {
    // Ignore further clicks on this recipe's heart until its request finishes: each click sends
    // !recipe.favorite from the same snapshot, so a quick second click would send the same value
    // again instead of undoing the first.
    if (favoritesInFlight.current.has(recipe.id)) return;
    favoritesInFlight.current.add(recipe.id);
    const isCurrent = captureSession();
    try {
      const updated = await updateRecipe(
        recipe.id,
        { favorite: !recipe.favorite },
        recipe,
        storageMode
      );
      if (!isCurrent()) return;
      setRecipes((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      // Functional update: the dialog may have been closed (or another recipe opened) while
      // the request was in flight; only refresh it if it still shows this recipe.
      setSelectedRecipe((cur) => (cur?.id === updated.id ? updated : cur));
    } catch (err) {
      reportError('Update favorite', err);
      showToast(errorMessage(err, 'Could not update favorite'));
    } finally {
      favoritesInFlight.current.delete(recipe.id);
    }
  };

  const handleRate = async (recipe: Recipe, rating: number) => {
    // One rating request per recipe at a time: two in flight could finish in either order and
    // leave the older rating saved. Clicks during the request are ignored, as for favorites.
    if (ratingsInFlight.current.has(recipe.id)) return;
    ratingsInFlight.current.add(recipe.id);
    const isCurrent = captureSession();
    try {
      const updated = await updateRecipe(recipe.id, { rating }, recipe, storageMode);
      if (!isCurrent()) return;
      setRecipes((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      // Functional update: the dialog may have been closed (or another recipe opened) while
      // the request was in flight; only refresh it if it still shows this recipe.
      setSelectedRecipe((cur) => (cur?.id === updated.id ? updated : cur));
    } catch (err) {
      reportError('Save rating', err);
      showToast(errorMessage(err, 'Could not save rating'));
    } finally {
      ratingsInFlight.current.delete(recipe.id);
    }
  };

  const handleDuplicate = async (recipe: Recipe) => {
    // A second click while the copy is being saved would create a second copy.
    if (duplicatesInFlight.current.has(recipe.id)) return;
    duplicatesInFlight.current.add(recipe.id);
    try {
      await duplicateRecipe(recipe);
    } catch (err) {
      reportError('Duplicate recipe', err);
      showToast(errorMessage(err, 'Could not duplicate recipe'));
    } finally {
      duplicatesInFlight.current.delete(recipe.id);
    }
  };

  const duplicateRecipe = async (recipe: Recipe) => {
    const isCurrent = captureSession();
    const copy = await createRecipe(
      {
        title: `${recipe.title} (Copy)`,
        description: recipe.description,
        category: recipe.category,
        difficulty: recipe.difficulty,
        prepTime: recipe.prepTime,
        cookTime: recipe.cookTime,
        servings: recipe.servings,
        rating: recipe.rating,
        favorite: false,
        tags: [...recipe.tags],
        ingredients: recipe.ingredients.map((i) => ({ ...i })),
        steps: [...recipe.steps],
        notes: recipe.notes,
        imageUrl: recipe.imageUrl,
        sourceUrl: recipe.sourceUrl,
      },
      storageMode
    );
    if (!isCurrent()) return;
    setRecipes((prev) => [copy, ...prev]);
    setSelectedRecipe(copy);
    showToast('Recipe duplicated');
  };

  const handleDelete = async (recipe: Recipe) => {
    const isCurrent = captureSession();
    try {
      await deleteRecipe(recipe.id, storageMode);
      if (!isCurrent()) return;
      setRecipes((prev) => prev.filter((r) => r.id !== recipe.id));
      setSelectedRecipe((cur) => (cur?.id === recipe.id ? null : cur));
      showToast('Recipe deleted');
    } catch (err) {
      reportError('Delete recipe', err);
      showToast(errorMessage(err, 'Could not delete recipe'));
    }
  };

  const handleExport = () => {
    const blob = new Blob([JSON.stringify(recipes, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `recipe-vault-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`Exported ${recipes.length} recipes`);
  };

  const closeRestoreSamples = useCallback(() => {
    setShowRestoreSamples(false);
    setRestoreError(null);
  }, []);

  // Runs from a click, so like the handlers above it is the UI boundary: every error is logged
  // with reportError and shown in the dialog, which stays open so the user can retry.
  const handleRestoreSamples = async (mode: SampleRestoreMode) => {
    const isCurrent = captureSession();
    setRestoringSamples(true);
    setRestoreError(null);
    try {
      const result = await restoreSampleRecipes(mode, storageMode);
      if (!isCurrent()) return;
      // Restored samples replace the ones in the list (matched by sample id, so an old
      // browser-preview "demo-" copy is replaced too) and the rest are added at the top.
      const byId = new Map(result.recipes.map((r) => [r.id, r]));
      setRecipes((prev) => [
        ...result.recipes,
        ...prev.filter((r) => !byId.has(canonicalSampleId(r.id))),
      ]);
      // A reset sample may be open in the detail dialog; show the restored version.
      setSelectedRecipe((cur) => (cur ? byId.get(canonicalSampleId(cur.id)) ?? cur : cur));
      setShowRestoreSamples(false);
      const n = result.restoredCount;
      showToast(
        n === 0
          ? 'All sample recipes are already there'
          : `Restored ${n} sample recipe${n === 1 ? '' : 's'}`
      );
    } catch (err) {
      reportError('Restore sample recipes', err);
      setRestoreError(errorMessage(err, 'Could not restore the sample recipes'));
    } finally {
      setRestoringSamples(false);
    }
  };

  const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    // One import at a time: a second file picked while the first is saving would be imported
    // alongside it. The Import button is also disabled while this runs.
    if (!file || importInFlight.current) return;
    importInFlight.current = true;
    setImporting(true);
    const isCurrent = captureSession();

    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.recipes)
        ? parsed.recipes
        : null;
      if (!list) {
        showToast('Invalid JSON backup format');
        return;
      }
      const created = await importRecipes(list as RecipeInput[], storageMode);
      if (!isCurrent()) return;
      setRecipes((prev) => [...created, ...prev]);
      showToast(`Imported ${created.length} recipe${created.length === 1 ? '' : 's'}`);
    } catch (err) {
      // JSON.parse's SyntaxError means the file itself is bad; anything else (a failed save
      // to the API or to browser storage) keeps its own message instead of being blamed on
      // the file.
      reportError('Import recipes', err);
      showToast(
        err instanceof SyntaxError ? 'Could not read JSON file' : errorMessage(err, 'Import failed')
      );
    } finally {
      importInFlight.current = false;
      setImporting(false);
    }
  };

  if (!authReady) {
    return (
      <div className="auth-page">
        <div className="empty-state">
          <ChefHat size={38} />
          <p>Checking session...</p>
          {slowStart && (
            <p role="status">
              Waking up the recipe service. After a quiet spell this can take up to a minute and a
              half.
            </p>
          )}
        </div>
      </div>
    );
  }

  if (!session) {
    return (
      <AuthScreen
        storageMode={storageMode}
        alertMessage={alertMessage}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  return (
    <div className="app-shell">
      <header className="top-nav no-print">
        <div className="nav-inner">
          <div className="brand">
            <div className="brand-mark">
              <ChefHat size={22} />
            </div>
            <div>
              <h1 className="brand-name">RecipeVault</h1>
              <span className={`storage-badge mode-${storageMode}`}>
                <Cloud size={12} />
                {STORAGE_LABELS[storageMode]}
              </span>
            </div>
          </div>

          <div className="nav-actions">
            <button
              type="button"
              className="icon-btn"
              onClick={handleExport}
              title="Export recipes as JSON"
              aria-label="Export recipes"
            >
              <Download size={18} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => fileInputRef.current?.click()}
              disabled={importing}
              title={importing ? 'Importing recipes…' : 'Import recipes from JSON'}
              aria-label="Import recipes"
            >
              <Upload size={18} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setShowRestoreSamples(true)}
              title="Restore sample recipes"
              aria-label="Restore sample recipes"
            >
              <RotateCcw size={18} />
            </button>
            <input
              name="importFile"
              ref={fileInputRef}
              type="file"
              accept="application/json"
              className="sr-only"
              onChange={(e) => void handleImportFile(e)}
            />
            <button
              type="button"
              className="icon-btn"
              onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
              title="Toggle theme"
              aria-label="Toggle color theme"
            >
              {theme === 'light' ? <Moon size={18} /> : <Sun size={18} />}
            </button>

            <button
              type="button"
              className="btn btn-ghost small"
              onClick={() => setShowSecurity(true)}
              title="Account identity & token status"
            >
              <ShieldCheck size={15} />
              Account
            </button>

            <button
              type="button"
              className="icon-btn"
              onClick={() => void handleSignOut()}
              title="Sign out"
              aria-label="Sign out"
            >
              <LogOut size={18} />
            </button>

            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setEditingRecipe(null);
                setShowForm(true);
              }}
            >
              <Plus size={18} />
              New Recipe
            </button>
          </div>
        </div>
      </header>

      <main className="main-content no-print">
        <section className="hero-bar">
          <div>
            <h2 className="hero-title">{session.displayName}&apos;s kitchen notebook</h2>
            <p className="hero-subtitle">
              {recipes.length} saved {recipes.length === 1 ? 'recipe' : 'recipes'} ·{' '}
              {favoriteCount} favorite{favoriteCount === 1 ? '' : 's'}
            </p>
          </div>

          <div className="search-wrap">
            <Search size={18} className="search-icon" />
            <input
              name="search"
              type="search"
              className="search-input"
              placeholder="Search recipes, ingredients, or #tags..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search recipes"
            />
            {search && (
              <button
                type="button"
                className="search-clear"
                onClick={() => setSearch('')}
                aria-label="Clear search"
              >
                <X size={15} />
              </button>
            )}
          </div>
        </section>

        <section className="filter-bar" aria-label="Filter recipes">
          <div className="pill-scroll">
            <button
              type="button"
              className={`filter-pill ${category === 'All' ? 'is-active' : ''}`}
              onClick={() => setCategory('All')}
            >
              All
            </button>
            {RECIPE_CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                className={`filter-pill ${category === cat ? 'is-active' : ''}`}
                onClick={() => setCategory(cat)}
              >
                {cat}
              </button>
            ))}
          </div>

          <div className="filter-right">
            <button
              type="button"
              className={`filter-pill fav-toggle ${favoritesOnly ? 'is-active' : ''}`}
              onClick={() => setFavoritesOnly((v) => !v)}
            >
              <Heart size={14} fill={favoritesOnly ? 'currentColor' : 'none'} />
              Favorites
            </button>

            <select
              name="sortBy"
              className="sort-select"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortOption)}
              aria-label="Sort recipes"
            >
              <option value="updated">Recently Updated</option>
              <option value="title">Title (A–Z)</option>
              <option value="quickest">Quickest First</option>
              <option value="rating">Highest Rated</option>
            </select>
          </div>
        </section>

        {loading ? (
          <div className="recipe-grid">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="skeleton-card" />
            ))}
          </div>
        ) : loadError ? (
          <div className="empty-state" role="alert">
            <ChefHat size={40} />
            <h3>Couldn't load your recipes</h3>
            <p>{loadError}</p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => session && void fetchUserRecipes(session.storage)}
            >
              <RotateCcw size={16} /> Try again
            </button>
          </div>
        ) : filteredRecipes.length === 0 ? (
          <div className="empty-state">
            <ChefHat size={40} />
            <h3>No recipes found</h3>
            <p>
              {recipes.length === 0
                ? 'Start your collection by adding your first favorite dish.'
                : 'Try adjusting your search or clearing your active filters.'}
            </p>
            {recipes.length === 0 ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setEditingRecipe(null);
                  setShowForm(true);
                }}
              >
                <Plus size={16} /> Add First Recipe
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  setSearch('');
                  setCategory('All');
                  setFavoritesOnly(false);
                }}
              >
                Clear Filters
              </button>
            )}
          </div>
        ) : (
          <section className="recipe-grid" aria-label="Recipes">
            {filteredRecipes.map((recipe) => (
              <RecipeCard
                key={recipe.id}
                recipe={recipe}
                onOpen={setSelectedRecipe}
                onToggleFavorite={(r) => void handleToggleFavorite(r)}
              />
            ))}
          </section>
        )}
      </main>

      <footer className="app-footer no-print">
        <p>
          RecipeVault · <strong>Microsoft Entra External ID</strong> +{' '}
          <strong>Azure Static Web Apps (Free)</strong> +{' '}
          <strong>Cosmos DB (Free Tier)</strong>
        </p>
      </footer>

      {selectedRecipe && (
        <RecipeDetailModal
          recipe={selectedRecipe}
          onClose={() => setSelectedRecipe(null)}
          onEdit={(r) => {
            setSelectedRecipe(null);
            setEditingRecipe(r);
            setShowForm(true);
          }}
          onDuplicate={(r) => void handleDuplicate(r)}
          onDelete={handleDelete}
          onToggleFavorite={(r) => void handleToggleFavorite(r)}
          onRate={(r, rating) => void handleRate(r, rating)}
        />
      )}

      {showForm && (
        <RecipeFormModal
          initial={editingRecipe}
          saving={saving}
          onCancel={() => {
            setShowForm(false);
            setEditingRecipe(null);
          }}
          onSubmit={handleSave}
        />
      )}

      {showSecurity && (
        <SecurityModal
          session={session}
          onClose={() => setShowSecurity(false)}
          // A token refresh for the same signed-in user: not a new session, so requests already
          // in flight stay valid and sessionGen is left alone.
          onSessionUpdated={(next) => setSession(next)}
          onSignOut={() => void handleSignOut()}
        />
      )}

      {showRestoreSamples && (
        <RestoreSamplesModal
          busy={restoringSamples}
          errorMessage={restoreError}
          onRestore={(mode) => void handleRestoreSamples(mode)}
          onClose={closeRestoreSamples}
        />
      )}

      {toast && (
        <div className="toast no-print" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}
