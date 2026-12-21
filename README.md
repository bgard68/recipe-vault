# RecipeVault

A personal recipe web app designed with a **zero-secret, keyless Azure architecture** — **no passwords, no API keys, no connection strings, and no tokens** are stored in plaintext in docs, `.env`, `appsettings*.json`, Bicep templates, app settings, or browser storage.

## Zero-Secret Security Architecture

| Layer | Service | How secrets are eliminated |
| --- | --- | --- |
| **User Login & Token Rotation** | **Microsoft Entra External ID** (50,000 MAU/mo free) | Handles sign-up, email passcode/password/social login, MFA, and auto-rotated RS256 JWKS signing keys. Zero passwords exist in your app or DB. |
| **Browser Token Handling** | **MSAL (`@azure/msal-browser`)** | Uses `cacheLocation: 'memoryStorage'` — tokens live **strictly in RAM** and are never written to `localStorage` or `sessionStorage`. |
| **Frontend Hosting** | **Azure Static Web Apps (Free)** | Static assets + SSL only; holds only public OAuth identifiers (no client secret). |
| **API Runtime** | **ASP.NET Core (.NET 11) on Azure App Service, Linux F1 (Free)** | Uses a **System-Assigned Managed Identity** (`DefaultAzureCredential`). Validates Entra RS256 JWTs with the framework's JWT bearer handler, which fetches, caches and rotates the signing keys. |
| **Database** | **Azure Cosmos DB for NoSQL (Free Tier)** | `disableLocalAuth: true` **disables primary/secondary keys at the platform level**. Access is granted solely via Cosmos DB RBAC (**Built-in Data Contributor**) to the web app's Managed Identity, through the Cosmos SDK (no EF Core, no Dapper: it is a document store). One container: `Recipes` (`/userId`). |
| **Monitoring (optional, off by default)** | **Application Insights + Log Analytics, availability test, alerts** | Deployed only with `enableMonitoring=true` (`provision-azure.ps1 -EnableMonitoring`), because it is billed; off, the app stays at \$0 but outages are not alerted. The workspace has a 0.15 GB/day ingestion cap; a standard availability test calls `GET /api/health` every 15 minutes from one location, and alert rules fire on it failing and on API 5xx errors, emailing the address given with `provision-azure.ps1 -AlertEmail` (never committed). Local (instrumentation-key) ingestion is disabled and the web app sends telemetry with its Managed Identity. When off, App Service's free log stream (`az webapp log tail`) and metrics remain. |

> **Honest Free Tier cost note:** Static Web Apps Free, Entra External ID (≤50k MAU), Cosmos DB Free Tier (1,000 RU/s & 25 GB) and App Service F1 are **\$0/mo**. Monitoring is off by default, which keeps it at \$0 (and means outages are not alerted). Turned on, the availability test (~96 runs a day, ~2,900 a month) and the two alert rules come to roughly **\$3-4/month** - *approximate, from memory: check current Azure pricing* - which is more than the \$1.00 budget alert below; Log Analytics is free only up to its monthly allowance (the daily cap is meant to stay within it). F1 has a daily CPU quota and unloads the app when idle (`.github/workflows/keep-warm.yml` pings it). Set a **\$1.00 Budget Alert** in Azure Cost Management.

## Zero Plaintext Secrets Checklist
- **`.env.example` / `.env`** — Only **public** OAuth identifiers and public URLs (`VITE_ENTRA_CLIENT_ID`, `VITE_ENTRA_AUTHORITY`, `VITE_ENTRA_KNOWN_AUTHORITY`, `VITE_API_BASE_URL`). Never put secrets in `VITE_*` variables.
- **`server/src/RecipeVault.WebApi/appsettings*.json`** — Contain **no keys or connection strings** (`Cosmos:Endpoint` is a public URL; local Cosmos dev authenticates via your `az login` identity using `DefaultAzureCredential`). `appsettings.Development.json` is git-ignored.
- **`infra/main.bicep`** — Contains **no `listKeys()` calls** and **no secret parameters**, and enforces `disableLocalAuth: true` on Cosmos DB and Application Insights.
- **Browser storage** — Tokens are **never** stored in `localStorage` or `sessionStorage` (`memoryStorage` only). The redirect sign-in keeps only its short-lived state (state, nonce, PKCE verifier) in `sessionStorage` and a cookie for the round trip to Microsoft, and MSAL clears both afterwards.

## Local Quick Start (no Azure setup required)
```powershell
cd C:\dev\recipe-vault
npm install
npm run build
npm run dev
```
Without Entra configured, the app opens a **Local Preview Mode** (sample recipes only, no credentials or tokens).

### Run the local API (keyless, .NET 11 SDK)
1. Copy `server/src/RecipeVault.WebApi/appsettings.Development.example.json` to `appsettings.Development.json` in the same folder (git-ignored).
   - Leave `Cosmos:Endpoint` blank to use a local JSON file store.
   - Or set `Cosmos:Endpoint` to your Cosmos URL and run `az login` so `DefaultAzureCredential` authenticates without any key.
2. Start it (listens on `http://localhost:7071`, where the Vite dev proxy sends `/api`):
   ```powershell
   npm run api:start
   ```
   Run the API tests with `npm run api:test`.
3. In a second terminal:
   ```powershell
   npm run dev
   ```

The local dev sign-in bypass works only when `LocalDevAuth:Enabled` is `true` (as in `appsettings.Development.example.json`) **and** the environment is `Development` **and** the API is not running on an Azure host (`WEBSITE_SITE_NAME` unset).

## Deploy to Azure (Keyless Bicep)

One script sets up everything, on free tiers, in a single resource group (`rg-recipevaultapp` in `centralus` by default):

```powershell
./scripts/setup-all.ps1 -TenantSubdomain <sub-domain>
```

It creates the Entra External ID tenant, sets up sign-in, deploys the Azure resources and configures the GitHub deploy workflows, without storing a credential anywhere. Read **[docs/setup.md](docs/setup.md)** first: it covers the prerequisites, the one-time tenant admin account, the deploy workflows, troubleshooting, the manual equivalent of each step, and cost.

## Compromise Recovery
- **Revoke a user across all devices:** In **Microsoft Entra External ID → Users → Revoke sessions** (or Microsoft Graph `POST /users/{id}/revokeSignInSessions`). Recipes stay untouched in Cosmos DB under `/userId`.
- **Signing key rotation:** Automatic via Microsoft Entra External ID's JWKS endpoint; the API's JWT bearer handler refreshes its keys when an unseen `kid` arrives.
- **No Cosmos keys exist to leak or rotate**, because `disableLocalAuth` is enabled, and there is no storage account.

## License

[MIT](LICENSE)
