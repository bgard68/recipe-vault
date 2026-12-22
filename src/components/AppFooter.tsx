import { LegalLinks } from './LegalLinks';

/** The footer: where recipes are kept (in the demo, only this browser) and the legal pages. */
export function AppFooter({ isDemo }: { isDemo: boolean }) {
  return (
    <footer className="app-footer no-print">
      {isDemo ? (
        <p>RecipeVault demo · Recipes are saved only in this browser</p>
      ) : (
        <p>
          RecipeVault · <strong>Microsoft Entra External ID</strong> +{' '}
          <strong>Azure Static Web Apps (Free)</strong> +{' '}
          <strong>Cosmos DB (Free Tier)</strong>
        </p>
      )}
      <p>
        <LegalLinks />
      </p>
    </footer>
  );
}
