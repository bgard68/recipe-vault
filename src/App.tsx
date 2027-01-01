import { useState } from 'react';
import { AccountDialogs } from './components/AccountDialogs';
import { AppFooter } from './components/AppFooter';
import { AppHeader } from './components/AppHeader';
import { AuthScreen } from './components/AuthScreen';
import { BackupPhotosDialog } from './components/BackupPhotosDialog';
import { DeleteAllDataDialog } from './components/DeleteAllDataDialog';
import { ImportRepeatsDialog } from './components/ImportRepeatsDialog';
import { KitchenDialogs } from './components/KitchenDialogs';
import { MakePublicDialog } from './components/MakePublicDialog';
import { ManageDemoView } from './components/ManageDemoView';
import { MealPlanView } from './components/MealPlanView';
import { RecipeDetailModal } from './components/RecipeDetailModal';
import { RecipeFormModal } from './components/RecipeFormModal';
import { RecipeGrid } from './components/RecipeGrid';
import { RecipeToolbar } from './components/RecipeToolbar';
import { RenewSignInDialog } from './components/RenewSignInDialog';
import { RestoreSamplesDialog } from './components/RestoreSamplesModal';
import { SaveConflictDialog } from './components/SaveConflictDialog';
import { SessionCheck } from './components/SessionCheck';
import { ShoppingListView } from './components/ShoppingListView';
import { useAppView } from './hooks/useAppView';
import { useCookingMemory } from './hooks/useCookingMemory';
import { useDeleteAllData } from './hooks/useDeleteAllData';
import { useImportExport } from './hooks/useImportExport';
import { useImportRepeats } from './hooks/useImportRepeats';
import { useKitchen } from './hooks/useKitchen';
import { useManageDemo } from './hooks/useManageDemo';
import { useMissingRecipes } from './hooks/useMissingRecipes';
import { usePublicRecipes } from './hooks/usePublicRecipes';
import { toolbarFilters, useRecipeFilters } from './hooks/useRecipeFilters';
import { useRecipeForm } from './hooks/useRecipeForm';
import { useRecipeMutations } from './hooks/useRecipeMutations';
import { useRecipes } from './hooks/useRecipes';
import { useRefreshRecipes } from './hooks/useRefreshRecipes';
import { useRestoreSamples } from './hooks/useRestoreSamples';
import { useSession } from './hooks/useSession';
import { useSessionEnd } from './hooks/useSessionEnd';
import { useTheme } from './hooks/useTheme';
import { useToast } from './hooks/useToast';
import { useViewBehindWindow } from './hooks/useViewBehindWindow';
import type { Recipe } from './types/recipe';
import { anyWriteInFlight } from './utils/writesInFlight';

export function App() {
  const { toast, showToast } = useToast();
  const { theme, toggleTheme } = useTheme();
  const auth = useSession({ notify: showToast });
  const { authReady, session, storageMode, captureSession } = auth;
  const recipeList = useRecipes(auth);
  const { recipes, setRecipes, versions, loading, loadError, fetchUserRecipes, clearRecipes, cancelLoad } = recipeList;
  const cookingMemory = useCookingMemory(session?.userId);
  const filters = useRecipeFilters(recipes);
  const { view, viewName, mainRef, changeView, goToRecipes, resetView } = useAppView();
  const recipesReady = !loading && loadError === null;
  const { showForm, editingRecipe, openForm, closeForm } = useRecipeForm((recipe) => mutations.startEditing(recipe));
  const kitchen = useKitchen({
    auth,
    view,
    recipes: recipesReady ? recipes : null,
    formOpen: showForm,
    notify: showToast,
  });
  const missingRecipes = useMissingRecipes({
    entries: kitchen.mealPlan.value.entries,
    recipes,
    shown: view === 'meal-plan',
    refresh: recipeList.refreshRecipes,
  });

  const [showSecurity, setShowSecurity] = useState(false);
  const [openedRecipe, setSelectedRecipe] = useState<Recipe | null>(null);
  // Shown as the list has it: whatever records a new version (a load, an import, a picture) updates the
  // list with it. Older content with that version would let an edit overwrite another device's change.
  const selectedRecipe = openedRecipe && (recipes.find(({ id }) => id === openedRecipe.id) ?? openedRecipe);

  usePublicRecipes({ ...auth, recipes, setRecipes, openRecipeId: (editingRecipe ?? selectedRecipe)?.id });
  const recipeContext = { storageMode, captureSession, notify: showToast, setRecipes, setSelectedRecipe, versions };
  const changes = () => mutations.changes;
  const manageDemo = useManageDemo({ ...recipeList, session, view, recipeContext, changes });

  const showCreated = useViewBehindWindow({
    view,
    windowOpen:
      selectedRecipe !== null || showForm || kitchen.dialog !== null || manageDemo.window.recipe !== null,
    recipeCount: recipes.length,
    mainRef,
    resetView,
    showRecipe: filters.showRecipe,
  });

  const mutations = useRecipeMutations({ ...recipeContext, recipes, selectedRecipe, onCreated: showCreated });
  const refresh = useRefreshRecipes({ ...recipeContext, ...recipeList, selectedRecipe, changes: mutations.changes });
  const restore = useRestoreSamples(recipeContext);
  const importRepeats = useImportRepeats();
  const importExport = useImportExport({
    recipes,
    askAboutRepeats: importRepeats.ask,
    storageMode,
    captureSession,
    notify: showToast,
    setRecipes,
    versions,
  });
  const deleteAll = useDeleteAllData({
    ...recipeContext,
    reloadRecipes: () => session && void fetchUserRecipes(session.storage),
    // A write that lands after the delete would bring its recipe back, so the delete waits.
    writesInFlight: anyWriteInFlight({
      saving: mutations.saving,
      resolving: mutations.resolving,
      duplicating: mutations.duplicating,
      importing: importExport.importing,
      restoringSamples: restore.restoringSamples,
    }),
    listLoading: loading,
    recipeCount: recipesReady ? recipes.length : null,
    documents: { mealPlan: kitchen.mealPlan, shoppingList: kitchen.shoppingList },
    onDeleted: () => {
      cancelLoad();
      mutations.forgetSubmissions();
      importExport.forgetSubmissions();
      manageDemo.adding.forgetSubmissions();
    },
  });

  const openDeleteAll = () => {
    setShowSecurity(false);
    deleteAll.openDeleteAll();
  };

  // However the session ended (sign-out, or an expiry found by a list load), nothing the last
  // person left open or searched for may reach the next one.
  useSessionEnd(session?.userId, () => {
    filters.resetFilters();
    setSelectedRecipe(null);
    closeForm();
    mutations.dismissConflict();
    setShowSecurity(false);
    restore.closeRestoreSamples();
    deleteAll.closeDeleteAll();
    clearRecipes();
    kitchen.reset();
    missingRecipes.reset();
    manageDemo.reset();
    resetView();
  });

  /** For a tag pressed in the open recipe. The toast says it to a screen reader in any view. */
  const showTag = (tag: string) => {
    const shown = filters.showTag(tag);
    setSelectedRecipe(null);
    goToRecipes();
    showToast(`Showing recipes tagged "${shown}".`);
  };

  const closeSavedForm = () => {
    kitchen.forgetExpiry();
    closeForm();
  };

  /** Also leaves the demo: both end on the sign-in screen. useSessionEnd above cleans up. */
  const handleSignOut = () => kitchen.signOutWhenSaved(auth.endSession);

  if (!authReady) return <SessionCheck slowStart={auth.slowStart} />;

  if (!session) {
    return (
      <AuthScreen
        storageMode={storageMode}
        alertMessage={auth.alertMessage}
        signIn={auth.signIn}
        onAuthenticated={auth.handleAuthenticated}
        stillSignedIn={auth.stillSignedIn}
      />
    );
  }

  return (
    <div className="app-shell">
      <AppHeader
        isDemo={auth.isDemo}
        storageMode={storageMode}
        theme={theme}
        importing={importExport.importing}
        listLoading={loading}
        listFailed={loadError !== null}
        fileInputRef={importExport.fileInputRef}
        onExport={importExport.handleExport}
        onImportFile={(e) => void importExport.handleImportFile(e)}
        onRestoreSamples={() => restore.setShowRestoreSamples(true)}
        onToggleTheme={toggleTheme}
        onAccount={() => setShowSecurity(true)}
        onSignOut={() => void handleSignOut()}
        onNewRecipe={() => openForm(null)}
        onManageDemo={manageDemo.canPublish ? () => changeView('manage-demo') : undefined}
        view={view}
        onViewChange={changeView}
      />

      <main className="main-content no-print" ref={mainRef} tabIndex={-1} aria-label={viewName}>
        {view === 'recipes' && (
          <>
            <RecipeToolbar
              displayName={session.displayName}
              recipeCount={recipes.length}
              countsKnown={recipesReady}
              refresh={refresh}
              {...toolbarFilters(filters)}
            />

            <RecipeGrid
              loading={loading}
              loadError={loadError}
              recipes={filters.filteredRecipes}
              totalCount={recipes.length}
              writesInFlight={deleteAll.waitingForWrites}
              onRetry={() => session && void fetchUserRecipes(session.storage)}
              onAddFirst={() => openForm(null)}
              onClearFilters={filters.clearFilters}
              onOpen={setSelectedRecipe}
              onToggleFavorite={(r) => void mutations.handleToggleFavorite(r)}
            />
          </>
        )}
        {view === 'meal-plan' && (
          <MealPlanView
            plan={kitchen.mealPlan}
            recipes={recipes}
            recipesReady={recipesReady}
            missing={missingRecipes}
            onOpenRecipe={(recipe, servings) => {
              cookingMemory.setServings(recipe.id, recipe.servings, servings);
              setSelectedRecipe(recipe);
            }}
            onAddToShoppingList={kitchen.addToShoppingList}
            notify={showToast}
          />
        )}
        {view === 'shopping-list' && (
          <ShoppingListView
            list={kitchen.shoppingList}
            recipes={recipes}
            recipesReady={recipesReady}
            onAddRecipes={kitchen.addToShoppingList}
            notify={showToast}
          />
        )}
        {view === 'manage-demo' && manageDemo.canPublish && <ManageDemoView manage={manageDemo} recipes={recipes} />}
      </main>

      <AppFooter isDemo={auth.isDemo} storageMode={storageMode} />

      {selectedRecipe && (
        <RecipeDetailModal
          recipe={selectedRecipe}
          cookingMemory={cookingMemory}
          editDisabled={mutations.quickUpdatingIds.has(selectedRecipe.id)}
          onClose={() => setSelectedRecipe(null)}
          onEdit={(r) => {
            setSelectedRecipe(null);
            openForm(r);
          }}
          onDuplicate={(r) => void mutations.handleDuplicate(r)}
          onDelete={mutations.handleDelete}
          onToggleFavorite={(r) => void mutations.handleToggleFavorite(r)}
          onRate={(r, rating) => void mutations.handleRate(r, rating)}
          // A link opens the recipe from the recipe service, which has no copy of a browser's own.
          onShare={storageMode === 'browser-local' ? undefined : kitchen.openShare}
          onMakePublic={manageDemo.canPublish ? ({ id }) => manageDemo.openWindow(id) : undefined}
          onAddToShoppingList={kitchen.addRecipe}
          addToListDisabled={kitchen.listLoading}
          onPlan={kitchen.openPlan}
          onShowTag={showTag}
          notify={showToast}
        />
      )}

      <KitchenDialogs kitchen={kitchen} notify={showToast} />
      <MakePublicDialog publications={manageDemo.publications} window={manageDemo.window} />

      {showForm && (
        <RecipeFormModal
          initial={editingRecipe}
          knownTags={filters.tags}
          saving={mutations.saving}
          onCancel={closeForm}
          onSubmit={(input, photo) => mutations.handleSave(input, editingRecipe, closeSavedForm, photo)}
        />
      )}

      {mutations.conflict && (
        <SaveConflictDialog
          recipeTitle={mutations.conflict.recipe.title}
          busy={mutations.resolving}
          onLoadTheirs={() => void mutations.loadTheirVersion()}
          onKeepMine={() => void mutations.keepMyChanges()}
          onDismiss={mutations.dismissConflict}
        />
      )}

      {showSecurity && (
        <AccountDialogs
          auth={auth}
          session={session}
          onClose={() => setShowSecurity(false)}
          onSignOut={() => void handleSignOut()}
          onDeleteAllData={openDeleteAll}
        />
      )}

      <ImportRepeatsDialog repeats={importRepeats} />
      <BackupPhotosDialog backup={importExport.photoBackup} />
      <RestoreSamplesDialog restore={restore} isDemo={auth.isDemo} />
      <DeleteAllDataDialog state={deleteAll} isDemo={auth.isDemo} />
      {/* The last window, so that it is on top of all others: each of them can be waiting for it. */}
      <RenewSignInDialog />

      {/* Always in the page, or a screen reader may miss its text. */}
      <div className="toast no-print" role="status">
        {toast}
      </div>
    </div>
  );
}
