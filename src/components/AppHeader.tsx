import {
  ChefHat,
  Cloud,
  Download,
  HardDrive,
  LogOut,
  Moon,
  Plus,
  RotateCcw,
  ShieldCheck,
  Sun,
  Upload,
} from 'lucide-react';
import type { ChangeEvent, RefObject } from 'react';
import type { AppView } from '../hooks/useAppView';
import type { StorageMode } from '../types/recipe';
import { DemoBar } from './DemoBar';
import { ViewNav } from './ViewNav';

const STORAGE_LABELS: Record<StorageMode, string> = {
  cosmos: 'Azure Cosmos DB (Free Tier)',
  'local-file': 'Local API',
  'browser-local': 'Local Browser Mode',
};

interface AppHeaderProps {
  /** The public demo: no account and no cloud storage, so the header must not name either. */
  isDemo: boolean;
  storageMode: StorageMode;
  theme: 'light' | 'dark';
  importing: boolean;
  /**
   * The recipe list is loading. New, Import and Restore wait for it: a load that read the list
   * before such a write was saved would then take the new recipe off the screen.
   */
  listLoading: boolean;
  /** The last list load failed, so what is on screen is not the user's whole list. */
  listFailed: boolean;
  fileInputRef: RefObject<HTMLInputElement | null>;
  onExport: () => void;
  onImportFile: (e: ChangeEvent<HTMLInputElement>) => void;
  onRestoreSamples: () => void;
  onToggleTheme: () => void;
  onAccount: () => void;
  onSignOut: () => void;
  onNewRecipe: () => void;
  view: AppView;
  onViewChange: (view: AppView) => void;
}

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
  onRestoreSamples,
  onToggleTheme,
  onAccount,
  onSignOut,
  onNewRecipe,
  view,
  onViewChange,
}: AppHeaderProps) {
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
              {isDemo ? <HardDrive size={12} /> : <Cloud size={12} />}
              {isDemo ? 'Demo' : STORAGE_LABELS[storageMode]}
            </span>
          </div>
        </div>

        <div className="nav-actions">
          <button
            type="button"
            className="icon-btn"
            onClick={onExport}
            // Only a list that has loaded is a backup: exporting before that, or after a failed
            // load, saved an empty or outdated file that looked like a good one.
            disabled={listLoading || listFailed}
            title={listLoading || listFailed ? 'Export is available once your recipes have loaded' : 'Export recipes as JSON'}
            aria-label="Export recipes"
          >
            <Download size={18} />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => fileInputRef.current?.click()}
            disabled={importing || listLoading}
            title={importing ? 'Importing recipes…' : 'Import recipes from JSON'}
            aria-label="Import recipes"
          >
            <Upload size={18} />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={onRestoreSamples}
            disabled={listLoading}
            title="Restore sample recipes"
            aria-label="Restore sample recipes"
          >
            <RotateCcw size={18} />
          </button>
          <input
            name="importFile"
            aria-label="Recipe JSON file to import"
            ref={fileInputRef}
            type="file"
            accept="application/json"
            className="sr-only"
            // Hidden from sight only: the keyboard still reaches it, so it follows the button.
            disabled={importing || listLoading}
            onChange={onImportFile}
          />
          <button
            type="button"
            className="icon-btn"
            onClick={onToggleTheme}
            title="Toggle theme"
            aria-label="Toggle color theme"
          >
            {theme === 'light' ? <Moon size={18} /> : <Sun size={18} />}
          </button>

          <button
            type="button"
            className="btn btn-ghost small"
            onClick={onAccount}
            title={isDemo ? 'About this demo' : 'Account identity & token status'}
          >
            <ShieldCheck size={15} />
            <span className="btn-label">Account</span>
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={onSignOut}
            title={isDemo ? 'Leave demo' : 'Sign out'}
            aria-label={isDemo ? 'Leave demo' : 'Sign out'}
          >
            <LogOut size={18} />
          </button>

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
