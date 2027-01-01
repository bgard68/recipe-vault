import type { StorageMode } from '../types/recipe';
import { LegalLinks } from './LegalLinks';

const WHERE_SAVED: Record<StorageMode, string> = {
  cosmos: 'Recipes are saved to your account',
  postgres: 'Recipes are saved to your account',
  'local-file': 'Recipes are saved on the computer that runs the recipe service',
  'browser-local': 'Recipes are saved only in this browser',
};

interface AppFooterProps {
  isDemo: boolean;
  storageMode: StorageMode;
}

/** The footer: where recipes are kept (in the demo, only this browser) and the legal pages. */
export function AppFooter({ isDemo, storageMode }: AppFooterProps) {
  return (
    <footer className="app-footer no-print">
      <p>
        {isDemo ? 'RecipeVault demo' : 'RecipeVault'} · {WHERE_SAVED[isDemo ? 'browser-local' : storageMode]}
      </p>
      <p>
        <LegalLinks />
      </p>
    </footer>
  );
}
