import { ChefHat, Cloud, Download, LogOut, Moon, Plus, RotateCcw, ShieldCheck, Sun, Upload } from 'lucide-react';
import type { ChangeEvent, RefObject } from 'react';
import type { StorageMode } from '../types/recipe';

const STORAGE_LABELS: Record<StorageMode, string> = {
  cosmos: 'Azure Cosmos DB (Free Tier)',
  'local-file': 'Local API',
  'browser-local': 'Local Browser Mode',
};

interface AppHeaderProps {
  storageMode: StorageMode;
  theme: 'light' | 'dark';
  importing: boolean;
  fileInputRef: RefObject<HTMLInputElement | null>;
  onExport: () => void;
  onImportFile: (e: ChangeEvent<HTMLInputElement>) => void;
  onRestoreSamples: () => void;
  onToggleTheme: () => void;
  onAccount: () => void;
  onSignOut: () => void;
  onNewRecipe: () => void;
}

export function AppHeader({
  storageMode,
  theme,
  importing,
  fileInputRef,
  onExport,
  onImportFile,
  onRestoreSamples,
  onToggleTheme,
  onAccount,
  onSignOut,
  onNewRecipe,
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
              <Cloud size={12} />
              {STORAGE_LABELS[storageMode]}
            </span>
          </div>
        </div>

        <div className="nav-actions">
          <button
            type="button"
            className="icon-btn"
            onClick={onExport}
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
            onClick={onRestoreSamples}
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
            title="Account identity & token status"
          >
            <ShieldCheck size={15} />
            Account
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={onSignOut}
            title="Sign out"
            aria-label="Sign out"
          >
            <LogOut size={18} />
          </button>

          <button type="button" className="btn btn-primary" onClick={onNewRecipe}>
            <Plus size={18} />
            New Recipe
          </button>
        </div>
      </div>
    </header>
  );
}
