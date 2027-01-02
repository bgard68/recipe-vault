import { useState } from 'react';
import { AccountDialogs } from './components/AccountDialogs';
import { ActionBar } from './components/ActionBar';
import { AppFooter } from './components/AppFooter';
import { AppHeader } from './components/AppHeader';
import { AuthScreen } from './components/AuthScreen';
import { DataDialogs } from './components/DataDialogs';
import { DemoQuestion } from './components/DemoQuestion';
import { KitchenDialogs } from './components/KitchenDialogs';
import { ManageDemoView } from './components/ManageDemoView';
import { MealPlanView } from './components/MealPlanView';
import { RecentlyDeletedDialog } from './components/RecentlyDeletedDialog';
import { RecipeDetailModal } from './components/RecipeDetailModal';
import { RecipeFormDialogs } from './components/RecipeFormDialogs';
import { RecipesView } from './components/RecipesView';
import { RenewSignInDialog } from './components/RenewSignInDialog';
import { SessionCheck } from './components/SessionCheck';
import { ShoppingListView } from './components/ShoppingListView';
import { useAppView } from './hooks/useAppView';
import { useCookingMemory } from './hooks/useCookingMemory';
import { useDeleteAllData } from './hooks/useDeleteAllData';
import { useDeletedRecipes } from './hooks/useDeletedRecipes';
import { useImportExport } from './hooks/useImportExport';
import { useImportRepeats } from './hooks/useImportRepeats';
import { useKitchen } from './hooks/useKitchen';
import { useManageDemo } from './hooks/useManageDemo';
import { useMissingRecipes } from './hooks/useMissingRecipes';
import { usePublicRecipes } from './hooks/usePublicRecipes';
import { useRecipeFilters } from './hooks/useRecipeFilters';
import { useRecipeForm } from './hooks/useRecipeForm';
import { useRecipeInDemo } from './hooks/useRecipeInDemo';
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
  const recipeForm = useRecipeForm((recipe) => mutations.startEditing(recipe));
  const { showForm, editingRecipe, openForm, closeForm } = recipeForm;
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

  const openRecipeId = (editingRecipe ?? selectedRecipe)?.id;
  usePublicRecipes({ ...auth, recipes, setRecipes, openRecipeId });
  const recipeContext = { storageMode, captureSession, notify: showToast, setRecipes, setSelectedRecipe, versions };
  const changes = () => mutations.changes;
  const recipeOpen = openRecipeId !== undefined;
  const manageDemo = useManageDemo({ ...recipeList, session, view, recipeContext, changes, recipeOpen });

  const showCreated = useViewBehindWindow({
    view,
    windowOpen:
      selectedRecipe !== null || showForm || kitchen.dialog !== null || manageDemo.demo.question.recipe !== null,
    recipeCount: recipes.length,
    mainRef,
    resetView,
    showRecipe: filters.showRecipe,
  });

  const deleted = useDeletedRecipes({ ...recipeList, storageMode, toast, notify: showToast, mainRef });
  const recipeInDemo = useRecipeInDemo({ manageDemo, bar: deleted.bar, captureSession, notify: showToast });
  const mutations = useRecipeMutations({
    ...recipeContext,
    notify: deleted.notifyOfMutation,
    recipes,
    selectedRecipe,
    onCreated: showCreated,
    onDeleted: (recipe) => deleted.offerUndo(recipe, mutations.handleRestore),
  });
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
      deleted.bar.clear();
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
    deleted.reset();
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

  const endSave = (continueWith?: Recipe) => {
    kitchen.forgetExpiry();
    recipeForm.endSave(continueWith);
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
        onRecentlyDeleted={deleted.openWindow}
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
        <ActionBar bar={deleted.bar} />
        {view === 'recipes' && (
          <RecipesView
            session={session}
            list={recipeList}
            recipesReady={recipesReady}
            filters={filters}
            refresh={refresh}
            onRecentlyDeleted={deleted.openWindow}
            writesInFlight={deleteAll.waitingForWrites}
            onAddFirst={() => openForm(null)}
            onOpen={setSelectedRecipe}
            onToggleFavorite={(r) => void mutations.handleToggleFavorite(r)}
          />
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
          deleteNote={recipeInDemo.deleteNote(deleted.deleteNote, selectedRecipe)}
          onToggleFavorite={(r) => void mutations.handleToggleFavorite(r)}
          onRate={(r, rating) => void mutations.handleRate(r, rating)}
          // A link opens the recipe from the recipe service, which has no copy of a browser's own.
          onShare={storageMode === 'browser-local' ? undefined : kitchen.openShare}
          demo={recipeInDemo.switchFor(selectedRecipe)}
          onAddToShoppingList={kitchen.addRecipe}
          addToListDisabled={kitchen.listLoading}
          onPlan={kitchen.openPlan}
          onShowTag={showTag}
          notify={showToast}
        />
      )}

      <KitchenDialogs kitchen={kitchen} notify={showToast} />
      <DemoQuestion question={manageDemo.demo.question} />

      <RecipeFormDialogs
        open={showForm}
        recipe={editingRecipe}
        knownTags={filters.tags}
        mutations={mutations}
        onCancel={closeForm}
        onSaved={endSave}
        inDemo={recipeInDemo.isInDemo(editingRecipe)}
        onUpdateDemo={recipeInDemo.updateAfterSave}
      />

      {showSecurity && (
        <AccountDialogs
          auth={auth}
          session={session}
          onClose={() => setShowSecurity(false)}
          onSignOut={() => void handleSignOut()}
          onDeleteAllData={openDeleteAll}
        />
      )}

      <DataDialogs data={{ importRepeats, importExport, restore, deleteAll }} isDemo={auth.isDemo} />
      {deleted.windowOpen && (
        <RecentlyDeletedDialog
          restore={mutations.handleRestore}
          refreshRecipes={deleted.refreshRecipes}
          onClose={deleted.closeWindow}
        />
      )}
      {/* The last window, so that it is on top of all others: each of them can be waiting for it. */}
      <RenewSignInDialog />

      {/* Always in the page, or a screen reader may miss its text. */}
      <div className={`toast no-print${deleted.bar.hidesToast ? ' behind-bar' : ''}`} role="status">
        {toast}
      </div>
    </div>
  );
}
