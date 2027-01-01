import {
  ChefHat,
  Cloud,
  Download,
  Globe,
  HardDrive,
  LogOut,
  Moon,
  Plus,
  RotateCcw,
  ShieldCheck,
  Sun,
  Trash2,
  Upload,
} from 'lucide-react';
import type { ChangeEvent, RefObject } from 'react';
import '../appHeaderMenu.css';
import type { AppView } from '../hooks/useAppView';
import type { StorageMode } from '../types/recipe';
import { DemoBar } from './DemoBar';
import { MoreActionsMenu, type MenuAction } from './MoreActionsMenu';
import { ViewNav } from './ViewNav';

const STORAGE_LABELS: Record<StorageMode, string> = {
  cosmos: 'Saved to your account',
  postgres: 'Saved to your account',
  // Only on a developer's own computer.
  'local-file': 'Local API',
  'browser-local': 'Saved in this browser',
};

interface AppHeaderProps {
  /** The public demo: no account and no cloud storage, so the header must not name either. */
  isDemo: boolean;
  storageMode: StorageMode;
  theme: 'light' | 'dark';
  importing: boolean;
  /**
   * The recipe list is loading. New, Import and both restores wait for it: a load that read the list
   * before such a write was saved would then take the new recipe off the screen.
   */
  listLoading: boolean;
  /** The last list load failed, so what is on screen is not the user's whole list. */
  listFailed: boolean;
  fileInputRef: RefObject<HTMLInputElement | null>;
  onExport: () => void;
  onImportFile: (e: ChangeEvent<HTMLInputElement>) => void;
  /** Only with an account. In the menu alone: on a wide screen its button is in RecipeToolbar. */
  onRecentlyDeleted?: () => void;
  onRestoreSamples: () => void;
  onToggleTheme: () => void;
  onAccount: () => void;
  onSignOut: () => void;
  onNewRecipe: () => void;
  /** Only for the site's owner. */
  onManageDemo?: () => void;
  view: AppView;
  onViewChange: (view: AppView) => void;
}

/** On a phone the less used actions are in the More menu, by name; the stylesheet shows one form. */
export function AppHeader({
  isDemo,
  storageMode,
  theme,
  importing,
  listLoading,
  listFailed,
  fileInputRef,
  onExport,
  onImportFile,
  onRecentlyDeleted,
  onRestoreSamples,
  onToggleTheme,
  onAccount,
  onSignOut,
  onNewRecipe,
  onManageDemo,
  view,
  onViewChange,
}: AppHeaderProps) {
  // Only a list that has loaded is a backup: exporting before that, or after a failed load, saved
  // an empty or outdated file that looked like a good one.
  const cannotExport = listLoading || listFailed;
  const cannotImport = importing || listLoading;
  const chooseImportFile = () => fileInputRef.current?.click();
  const leaveLabel = isDemo ? 'Leave demo' : 'Sign out';
  const menuActions: MenuAction[] = [
    { label: 'Export recipes', icon: Download, onSelect: onExport, disabled: cannotExport },
    { label: 'Import recipes', icon: Upload, onSelect: chooseImportFile, disabled: cannotImport },
    ...(onRecentlyDeleted
      ? [{ label: 'Recently deleted', icon: Trash2, onSelect: onRecentlyDeleted, disabled: listLoading }]
      : []),
    { label: 'Restore sample recipes', icon: RotateCcw, onSelect: onRestoreSamples, disabled: listLoading },
    ...(onManageDemo ? [{ label: 'Manage demo', icon: Globe, onSelect: onManageDemo }] : []),
    { label: 'Account', icon: ShieldCheck, onSelect: onAccount },
    { label: leaveLabel, icon: LogOut, onSelect: onSignOut },
  ];

  return (
    <header className="top-nav no-print">
      <div className="nav-inner">
        <div className="brand">
          <div className="brand-mark">
            <ChefHat size={22} />
          </div>
          <div>
            <h1 className="brand-name">RecipeVault</h1>
            <span className={`storage-badge mode-${storageMode}`}>
              {storageMode === 'browser-local' ? <HardDrive size={12} /> : <Cloud size={12} />}
              {isDemo ? 'Demo' : STORAGE_LABELS[storageMode]}
            </span>
          </div>
        </div>

        <div className="nav-actions">
          <button
            type="button"
            className="icon-btn wide-only"
            onClick={onExport}
            disabled={cannotExport}
            title={cannotExport ? 'Export is available once your recipes have loaded' : 'Export recipes to a file'}
            aria-label="Export recipes"
          >
            <Download size={18} />
          </button>
          <button
            type="button"
            className="icon-btn wide-only"
            onClick={chooseImportFile}
            disabled={cannotImport}
            title={importing ? 'Importing recipes…' : 'Import recipes from a file'}
            aria-label="Import recipes"
          >
            <Upload size={18} />
          </button>
          <button
            type="button"
            className="icon-btn wide-only"
            onClick={onRestoreSamples}
            disabled={listLoading}
            title="Restore sample recipes"
            aria-label="Restore sample recipes"
          >
            <RotateCcw size={18} />
          </button>
          {onManageDemo && (
            <button
              type="button"
              className="icon-btn wide-only"
              onClick={onManageDemo}
              title="Manage demo"
              aria-label="Manage demo"
              aria-current={view === 'manage-demo' ? 'page' : undefined}
            >
              <Globe size={18} />
            </button>
          )}
          <input
            name="importFile"
            aria-label="Recipe JSON file to import"
            ref={fileInputRef}
            type="file"
            accept="application/json"
            className="sr-only"
            // The Import button opens it, for the keyboard too. As a Tab stop of its own it would
            // take focus where nobody can see it.
            tabIndex={-1}
            disabled={cannotImport}
            onChange={onImportFile}
          />
          <button
            type="button"
            className="icon-btn"
            onClick={onToggleTheme}
            title="Switch between light and dark"
            aria-label="Toggle color theme"
          >
            {theme === 'light' ? <Moon size={18} /> : <Sun size={18} />}
          </button>

          <button
            type="button"
            className="btn btn-ghost small wide-only"
            onClick={onAccount}
            title={isDemo ? 'About this demo' : 'Your account and sign-in'}
          >
            <ShieldCheck size={15} />
            <span>Account</span>
          </button>

          <button
            type="button"
            className="icon-btn wide-only"
            onClick={onSignOut}
            title={leaveLabel}
            aria-label={leaveLabel}
          >
            <LogOut size={18} />
          </button>

          <div className="narrow-only">
            <MoreActionsMenu text="More" actions={menuActions} />
          </div>

          <button type="button" className="btn btn-primary" onClick={onNewRecipe} disabled={listLoading}>
            <Plus size={18} />
            New Recipe
          </button>
        </div>
      </div>
      {isDemo && <DemoBar onSignIn={onSignOut} />}
      <ViewNav view={view} onChange={onViewChange} />
    </header>
  );
}
