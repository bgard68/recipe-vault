# RecipeVault

A personal recipe book: React on Azure Static Web Apps, an ASP.NET Core API on App Service and
PostgreSQL on Neon, all on free tiers. The running app stores **one secret**, its database password, in the API's
app settings, and no password, API key, connection string or token is stored in docs, `.env`, `appsettings*.json` or
Bicep templates.

Until 1 January 2027 the live app used Azure Cosmos DB. That code, its template and its tests stay, so that the app can
[go back](docs/setup.md#go-back-to-cosmos-db).

**[Try it live](https://yellow-flower-0913ee710.4.azurestaticapps.net/?demo)**: the demo needs no account and
keeps its recipes only in your browser.

[![CI](https://github.com/bgard68/recipe-vault/actions/workflows/ci.yml/badge.svg)](https://github.com/bgard68/recipe-vault/actions/workflows/ci.yml)
[![CodeQL](https://github.com/bgard68/recipe-vault/actions/workflows/codeql.yml/badge.svg)](https://github.com/bgard68/recipe-vault/actions/workflows/codeql.yml)

## Features

- Create, edit, search, tag, rate and favourite recipes, with ingredients (dragged into order by
  mouse or finger, or moved with arrows), steps, notes, a photo link and a source link.
- Pick, paste or drop a photo of your own; it is made small in your browser, and only you see it.
- Tag a recipe by typing a few letters and picking from your own tags and the holidays. Tap a tag on
  an open recipe to see every recipe that has it. The search box also filters by recipe type, tag,
  holiday, favourites, easy recipes and those of 30 minutes or less.
- Search by words, which must all be found in the title, type, description, tags or ingredients, or filter
  by tag with `#vegan`; a tag with spaces is quoted, `#"gluten free"`. Accents do not
  matter, and a search that finds nothing is tried again with one letter of a word changed.
- While cooking, tick off ingredients and steps. The ticks and the chosen servings stay until you sign
  out or reload the page, and an open recipe keeps the screen on where the browser allows it.
- Paste a recipe's text, such as a social media post, or a recipe page's source, to fill in a new recipe's
  form. It is read in your browser and saved only when you press Create Recipe. When headings are missing,
  the form asks you to check the ingredients and steps.
- Meal plan: plan recipes for a day, each with its own number of servings.
- Shopping list: add the ingredients of a recipe or of planned recipes, add your own items,
  drag them into the order you want, and cross them off in place.
- Send a shopping list, a recipe or a week's meal plan as plain text from your device's own share menu,
  to an app you pick, such as Messages or email. The button shows where the browser has that menu.
- Share one recipe by a link that works without an account, and turn the link off again, or all your
  links at once with Stop All Sharing in Account. Sharing is off until the site's owner [sets an address for reports](docs/setup.md#shared-links-settings-and-takedown).
- Try it without an account: the demo keeps recipes only in your browser.
- For the site's owner only, and off until the owner's account [is set](docs/setup.md#public-recipes):
  - **Manage demo** lists all recipes, each with one switch that puts it in the demo or takes it out, also those that
    come with the app. The owner's recipes can also be given to new accounts.
  - Use your own version of a recipe in place of the one that comes with the app.
  - **Save and Update Demo** saves an edit and shows it in the demo with one press. Your own notes and photo are
    shown to others only after you tick them.
- Import and export recipes as JSON. An import asks first when the list already has some of the file's
  recipes. Every account starts with sample recipes, which can be restored or reset.
- Refresh the list to see what another tab or device has added, changed or deleted.
- Undo a delete, or with an account put a recipe back from **Recently deleted** for 30 days.
- Delete your recipes, meal plan, shopping list or all three at once from Account, after typing
  `DELETE` to confirm.
- Ask by private email, from Account, to have your sign-in account deleted, or about privacy. The email
  address is shown only on request, and only if the site's owner has set one.
- Sign-up and sign-in through Microsoft Entra External ID. A reload stays signed in;
  tokens stay in the tab's storage until you sign out or close the tab. A restored or duplicated tab
  may still be signed in, so sign out on a shared computer.
- Safe under retries and races: idempotent creates and imports, and a "changed elsewhere" dialog
  instead of silently overwriting another tab's edit.
- Waits for a sleeping free-tier API and says so, instead of failing.

## Tech stack

| Layer | Technology |
| --- | --- |
| Web app | React 19, TypeScript 6, Vite 8, MSAL 5 (`@azure/msal-browser`) |
| API | ASP.NET Core on .NET 11, Clean Architecture |
| Database | PostgreSQL 18 on Neon Free, with Npgsql; Azure Cosmos DB for NoSQL (free tier) is kept to go back to |
| Sign-in | Microsoft Entra External ID |
| Hosting | Azure Static Web Apps Free, Azure App Service F1 |
| Infrastructure | Bicep, PowerShell setup scripts |
| Tests | xUnit, Node test runner, Playwright, PostgreSQL in Docker; Cosmos DB emulator (set aside) |
| CI/CD | GitHub Actions with OIDC, CodeQL, gitleaks, Dependabot |

## Architecture

```mermaid
flowchart LR
    U[Browser: React SPA] -- "sign-in pop-up" --> E[Entra External ID]
    U -- "Bearer token" --> A[ASP.NET Core API<br/>App Service F1]
    A -- "password, TLS" --> C[(PostgreSQL on Neon<br/>one table)]
    S[Static Web Apps] -- "serves" --> U
```

Why each part was chosen, and how the app handles idempotency, races, cancellation and a
compromised account: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Security: as few secrets as possible

This is the live app, on PostgreSQL. On Cosmos DB the API has no secret at all, because that account's keys are disabled.

| Layer | Service | How secrets are avoided |
| --- | --- | --- |
| **User login and token rotation** | **Microsoft Entra External ID** (50,000 MAU/month free) | Handles sign-up, email passcode/password/social login, MFA, and auto-rotated RS256 signing keys. No password is stored in the app or the database. |
| **Browser token handling** | **MSAL (`@azure/msal-browser`)** | `cacheLocation: 'sessionStorage'`: tokens stay in **that tab's `sessionStorage`**, as plain text, until sign-out or until the tab is closed, never in `localStorage` or a cookie. The CSP allows only the app's own scripts. Why, and what removes them: [ARCHITECTURE.md](docs/ARCHITECTURE.md#why-this-stack). |
| **Frontend hosting** | **Azure Static Web Apps (Free)** | Static assets and TLS only; holds only public OAuth identifiers (no client secret). |
| **API runtime** | **ASP.NET Core (.NET 11) on Azure App Service, Linux F1 (Free)** | Validates Entra RS256 tokens with the framework's JWT bearer handler, which fetches, caches and rotates the signing keys. |
| **Database** | **PostgreSQL on Neon (Free)** | This is the **one stored secret**: the password is in the API's app settings, never in the repository. Its role can read and change the rows of one table, and can create, change or drop none. The connection is encrypted and the server's certificate is checked. |
| **Deploys** | **GitHub Actions** | Sign in to Azure with **OIDC**, so no Azure credential is stored. The one deploy token is a secret on the `production` environment, which only `main` can use. |
| **Monitoring (optional, off by default)** | **Application Insights, Log Analytics, availability test, alerts** | Deployed only with `enableMonitoring=true` (`provision-azure.ps1 -EnableMonitoring`), because it is billed. Local (instrumentation-key) ingestion is disabled; the API sends telemetry with its managed identity. Off, the app stays at \$0, and App Service's free log stream (`az webapp log tail`) and metrics remain. |

> **Cost:** Static Web Apps Free, Entra External ID (up to 50k MAU), Neon Free (100 compute-hours and
> 5 GB of traffic a month, 1 GB of storage) and App Service F1 are **\$0/month**. Monitoring is off by default to keep it
> that way, which means no Azure alerts. Instead a free uptime monitor asks for `/api/health`
> every 5 minutes: it is the main outage alert and keeps the free API awake
> ([how to set one up](docs/setup.md#8-set-up-the-uptime-monitor)). The GitHub check
> `keep-warm.yml` is the backup alert and can be hours late. Azure monitoring, turned on, costs
> roughly **\$3-4/month** (*approximate, from memory: check current Azure pricing*). Set a
> **\$1.00 budget alert** in Azure Cost Management. Details: [docs/setup.md](docs/setup.md#cost).

### Secrets checklist

- **`.env.example` / `.env`**: only **public** OAuth identifiers and public URLs
  (`VITE_ENTRA_CLIENT_ID`, `VITE_ENTRA_AUTHORITY`, `VITE_ENTRA_KNOWN_AUTHORITY`,
  `VITE_ENTRA_API_SCOPE`, `VITE_API_BASE_URL`). Never put a secret in a `VITE_*` variable: it is
  inlined into the public bundle. `.env` is git-ignored.
- **`server/src/RecipeVault.WebApi/appsettings*.json`**: **no keys or connection strings**
  (`Cosmos:Endpoint` is a public URL; local Cosmos DB access uses your `az login` identity through
  `DefaultAzureCredential`). `appsettings.Development.json` is git-ignored.
- **`infra/main.bicep`**: **no `listKeys()` calls**;
  enforces `disableLocalAuth: true` on Cosmos DB and Application Insights. Five parameters are marked
  `@secure()`, to keep their values out of the deployment history: the email address for alerts, the
  one for reports of shared recipes, the hashes of blocked links, the user ID of who may make recipes public, and
  the PostgreSQL connection string, which is the only one that holds a password. Their values are passed in at
  deploy time and never written to a file in the repository.
- **The API's app settings**: no secret with Cosmos DB. With PostgreSQL, as on the live app, `Postgres__ConnectionString` holds the database
  password, and whoever may manage the web app can read it.
- **Browser storage**: a signed-in user's own tokens are in that tab's `sessionStorage` until sign-out
  or until the tab is closed. They are **never** in `localStorage` or a cookie.
- **The repository**: gitleaks scans every push to `main` and every pull request to it.

## Quick start

No Azure needed. Without Entra settings the app opens in **local preview mode** (sample recipes,
no credentials).

A site with Entra sign-in also has a **demo**: open `/?demo`, or choose **Try the demo** on the
sign-in screen. It needs no account, keeps its recipes only in that browser, and sends nothing of the
visitor's to the API or Microsoft; it only reads the [public recipes](docs/ARCHITECTURE.md#public-recipes) from
the API, and linked photos still load from their own sites. Without Entra settings `/?demo` does nothing.

| Task | Command |
| --- | --- |
| Install (Node 24 or later; CI and the web deploy use Node 26) | `npm install` |
| Run the web app | `npm run dev` |
| Run the local API (.NET 11 SDK) | `npm run api:start` (listens on `http://localhost:7071`) |
| Build | `npm run build` |
| Lint | `npm run lint` |
| Web tests | `npm test` |
| API tests | `npm run api:test` |
| End-to-end tests | `npm run test:e2e` (run `npx playwright install chromium` once first) |

**Local API setup:** copy `server/src/RecipeVault.WebApi/appsettings.Development.example.json` to
`appsettings.Development.json` (git-ignored). Leave `Cosmos:Endpoint` blank to use a local JSON
file, or set it to your Cosmos DB URL and run `az login`. Then run `npm run api:start` and, in a
second terminal, `npm run dev`; the Vite dev server sends `/api` to the local API.

The local sign-in bypass works only when `LocalDevAuth:Enabled` is `true` (as in the example
file) **and** the environment is `Development` **and** the API is not on an Azure host
(`WEBSITE_SITE_NAME` unset). For the same reason the local JSON file store is refused on an
Azure host: there the API will not start without a configured database
([how it is chosen](docs/setup.md#choose-the-database)).

## Repository layout

```
recipe-vault/
├── src/                     React SPA: api/, hooks/, components/, utils/, types/, data/
├── index.html, redirect.html  Vite entry points (redirect.html is the page MSAL's sign-in pop-up returns to)
├── privacy.html, terms.html   Vite entry points: the privacy and terms pages, without scripts
├── server/
│   ├── src/
│   │   ├── RecipeVault.Domain          Recipe, rules and limits
│   │   ├── RecipeVault.Application     Service, idempotency, store interfaces
│   │   ├── RecipeVault.Infrastructure  Cosmos DB, PostgreSQL and local file stores, samples
│   │   └── RecipeVault.WebApi          Endpoints, sign-in, rate limiting
│   ├── tests/
│   │   ├── RecipeVault.UnitTests
│   │   ├── RecipeVault.ApiTests
│   │   ├── RecipeVault.PostgresTests     Needs PostgreSQL: scripts/postgres-tests.sh starts one
│   │   ├── RecipeVault.PostgresApiTests  The same
│   │   ├── RecipeVault.DataCopyTests     The same
│   │   └── RecipeVault.CosmosTests       Needs the Cosmos DB emulator; set aside
│   └── tools/                   Never deployed
│       ├── RecipeVault.DataCopy        Copies the data from one database to the other
│       └── RecipeVault.Restore         Opens the app's backups of PostgreSQL
├── test/                    Web tests (Node test runner)
├── e2e/                     Playwright end-to-end tests
├── infra/                   Bicep: Azure resources and the External ID tenant
├── scripts/                 Setup and provisioning scripts, the PostgreSQL and Cosmos DB test runners
├── docs/                    Documentation
└── .github/workflows/       CI, deploys, CodeQL, secret scan, dependency review, NuGet audit, actionlint, Bicep lint, soak, keep-warm, backup alert
```

## Testing

Nineteen suites: API unit tests, API tests over HTTP, three on a real PostgreSQL, one for the restore tool, Cosmos DB
emulator tests, web tests, Playwright end-to-end tests, eight for the CI scripts and two for the setup scripts. The Cosmos DB
tests and two of the CI script suites are set aside for now. Architecture tests enforce the server's layers, the web app's layers, no silent
`catch`, and no HTML-injection sinks. Counts, commands and CI gates:
[docs/TESTING.md](docs/TESTING.md).

## Deploy to Azure

One script sets up everything, on free tiers, in a single resource group (`rg-recipevaultapp`
in `centralus` by default):

```powershell
./scripts/setup-all.ps1 -TenantSubdomain <sub-domain>
```

It creates the Entra External ID tenant, sets up sign-in, deploys the Azure resources and
configures the GitHub deploy workflows, without storing an Azure sign-in credential (the one
secret it stores is the Static Web Apps deployment token, which the site's deploy needs). A new installation uses Cosmos DB,
or [PostgreSQL](docs/NEON-SETUP.md) with `-Database Postgres`, which then also stores the database password in Azure. Read
**[docs/setup.md](docs/setup.md)** first: prerequisites, the one-time tenant admin, what setup
stores and where, the deploy workflows, troubleshooting, the manual steps, cost and tear-down.

A push to `main` runs CI once and deploys only what changed: API code deploys the API, web code
deploys the web app, and documentation runs neither. A deploy runs only after CI's checks pass
for that commit; when both parts changed, the web app deploys only after the API deploy succeeds.
The web deploy then smoke-checks the live site.

## Documentation

| Doc | Covers |
| --- | --- |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Parts, why this stack, layers, API, idempotency, concurrency, cancellation, security, compromised accounts |
| [docs/DATABASE.md](docs/DATABASE.md) | PostgreSQL and Cosmos DB: documents and fields, limits, backups, indexing, local file store, recovery |
| [docs/TESTING.md](docs/TESTING.md) | Every suite, counts, how to run them, CI gates, what is not covered |
| [docs/setup.md](docs/setup.md) | Azure and Entra setup, choosing the database, workflows, Cosmos DB emulator tests, cost, tear-down |
| [docs/NEON-SETUP.md](docs/NEON-SETUP.md) | PostgreSQL on Neon step by step: account, database, backup key, app settings, changing the password, common errors |
| [docs/RESTORE.md](docs/RESTORE.md) | Backup policy, point-in-time restore, pointing the API back, restore cost, per-user restore from an export, the app's own backups of PostgreSQL |
| [docs/LESSONS-LEARNED.md](docs/LESSONS-LEARNED.md) | What went wrong, how it was found and fixed, what prevents it now, why the app left Cosmos DB, and which agents did what |
| [docs/HOW-THE-AGENTS-WORK.md](docs/HOW-THE-AGENTS-WORK.md) | The agents that build and check the app: their roles, process and commands, how they attack it, and what they found |
| [SECURITY.md](SECURITY.md) | Reporting a vulnerability |

## Compromise recovery

- **Revoke a user on every device:** Microsoft Entra External ID > Users > Revoke sessions (or
  Microsoft Graph `POST /users/{id}/revokeSignInSessions`). An access token already issued works
  until it expires. Recipes stay in the database under the user's ID. Full steps:
  [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#when-an-account-is-compromised).
- **Signing key rotation:** automatic, through Entra's published keys; the API fetches a new key
  when it sees an unknown `kid`.
- **No Cosmos DB keys exist** to leak or rotate, because `disableLocalAuth` is on, and there is no
  storage account.
- **The PostgreSQL password** is the one that can leak:
  [what to do then](docs/ARCHITECTURE.md#when-the-database-password-leaks).
- **Data:** the app makes an encrypted backup of its own at most once a day and keeps them for up to 30 days. On
  Cosmos DB, continuous backup restores to any point in the last 7 days. Runbook: [docs/RESTORE.md](docs/RESTORE.md).

## Lessons learned

What went wrong — from a forged identity header to an emulator that drops large uploads
— each with how it was found, the fix, and what now prevents it:
[docs/LESSONS-LEARNED.md](docs/LESSONS-LEARNED.md).

## License

[MIT](LICENSE), except the photos in `src/assets/recipeTypes` and `src/assets/sampleRecipes`:
those are from Unsplash, under the [Unsplash License](https://unsplash.com/license), but for
`dinner.webp`, `saltine-toffee.webp`, `snickerdoodles.webp`, `cheesy-chicken-chili.jpg`,
`champion-bean-cheese-dip.jpg`, `mexican-chili.jpg`, `meat-loaf.jpg`, `taco-soup.jpg`,
`neiman-marcus-casserole.jpg`, `stampede-soup.jpg`, `white-trash.jpg`, `sausage-balls.jpg`,
`cream-cheese-sausage-balls.jpg`, `sweet-potato-casserole.jpg`, `corned-beef-cabbage.jpg`,
`baked-spaghetti.jpg`, `snickerdoodle-cheesecake-bars.jpg`, `stuffed-crescents.jpg`,
`pancakes-waffles.jpg`, `buttermilk-biscuits.jpg`, `brownie-cupcakes.jpg`,
`cranberry-orange-scones.jpg`, `chocolate-espresso-loaf.jpg`, `chicken-broccoli-bake.jpg`,
`chex-mix-1952.jpg`, `chex-mix-1979.jpg`, `chex-mix-betty-crocker.jpg` and
`chex-mix-play-party-plan.jpg`,
which the owner made with an AI tool, as they did the sign-in photo in `src/assets/signIn`.
The fonts in `src/fonts`, Inter and Fraunces, are copies from [Fontsource](https://fontsource.org)
under the SIL Open Font License 1.1; its texts are in `public/licenses`.
