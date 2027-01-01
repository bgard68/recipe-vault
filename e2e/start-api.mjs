// Starts the .NET API for the E2E run (playwright.config.ts runs this as a webServer command).
//
// It empties the run's data folder first, so every run starts from the sample recipes and nothing
// a previous run left behind. That happens here, once, before the API starts, rather than in
// playwright.config.ts, which every Playwright worker loads again mid-run.
//
// Sign-in uses the API's existing local development bypass, unchanged: LocalDevAuthGate turns it
// on only when the environment is Development, LocalDevAuth:Enabled is true and WEBSITE_SITE_NAME
// (set on every Azure App Service instance) is absent. This script sets the first two and refuses
// to run where the third is present.
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { safeDataDir } from './dataDirGuard.mjs';

const dataDir = process.env.RECIPE_VAULT_E2E_DATA_DIR;
const apiUrl = process.env.RECIPE_VAULT_E2E_API_URL;
if (!dataDir || !apiUrl) {
  console.error('start-api.mjs: RECIPE_VAULT_E2E_DATA_DIR and RECIPE_VAULT_E2E_API_URL must be set (see playwright.config.ts).');
  process.exit(2);
}
if (process.env.WEBSITE_SITE_NAME) {
  console.error('start-api.mjs: WEBSITE_SITE_NAME is set, so this looks like Azure App Service. Refusing to start the E2E API.');
  process.exit(2);
}

// The folder must be the run's own: exactly <OS temp>/recipe-vault-e2e (see dataDirGuard.mjs).
// Anything else is refused before the recursive delete, so a wrong variable deletes nothing.
let safeDir;
try {
  safeDir = safeDataDir(dataDir, tmpdir());
} catch (error) {
  console.error(`start-api.mjs: ${error.message} Refusing to delete it.`);
  process.exit(2);
}
rmSync(safeDir, { recursive: true, force: true });
mkdirSync(safeDir, { recursive: true });

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const project = path.join(repoRoot, 'server', 'src', 'RecipeVault.WebApi');

const child = spawn(
  'dotnet',
  ['run', '--project', project, '--no-launch-profile', '--', '--urls', apiUrl],
  {
    // The project folder is the content root, as when a developer runs the API from there.
    cwd: project,
    stdio: 'inherit',
    env: {
      ...process.env,
      ASPNETCORE_ENVIRONMENT: 'Development',
      LocalDevAuth__Enabled: 'true',
      // The local JSON store in the run's folder. Cosmos__Endpoint is blanked so a developer's
      // user secrets or appsettings.Development.json cannot point the run at a real database;
      // the tests also check /api/health reports local-file before they change anything.
      LocalStore__FilePath: path.join(dataDir, 'recipes.json'),
      Cosmos__Endpoint: '',
      // The one account that may make recipes public (publicRecipes.spec.ts): the local dev user, by
      // the id in LocalDevUser.cs.
      Publishing__OwnerUserId: 'local-dev-user',
      // Every E2E request comes from 127.0.0.1 as the one local dev user, so the whole suite shares
      // one per-address budget and one per-user budget (each 120 requests and 10 imports a minute
      // by default). Raised for this throwaway process only, so a fast run is not refused with
      // 429s; appsettings.json and production are unchanged.
      RateLimiting__PermitsPerMinute: '6000',
      RateLimiting__ImportsPerMinute: '600',
      RateLimiting__UserPermitsPerMinute: '6000',
      RateLimiting__UserImportsPerMinute: '600',
      // Opening a shared link has its own two budgets, 30 a minute per address and 120 in total.
      RateLimiting__SharedPermitsPerMinute: '600',
      RateLimiting__SharedPermitsPerMinuteInTotal: '600',
      // So does reading the public recipes, which every page of the demo does: 60 and 600.
      RateLimiting__PublicPermitsPerMinute: '6000',
      RateLimiting__PublicPermitsPerMinuteInTotal: '6000',
    },
  }
);

child.on('error', (err) => {
  console.error(`start-api.mjs: could not start dotnet: ${err.message}`);
  process.exit(1);
});
child.on('exit', (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0));
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}
