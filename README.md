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
| **Monitoring (optional, off by default)** | **Application Insights + Log Analytics** | Deployed only with `enableMonitoring=true`, because ingestion past the free allowance is billed per GB. When on, local (instrumentation-key) ingestion is disabled and the web app sends telemetry with its Managed Identity. When off, App Service's free log stream (`az webapp log tail`) and metrics remain. |

> **Honest Free Tier cost note:** Static Web Apps Free, Entra External ID (≤50k MAU), Cosmos DB Free Tier (1,000 RU/s & 25 GB) and App Service F1 are **\$0/mo**. Monitoring is not deployed by default; if you turn it on (`enableMonitoring=true`), Log Analytics is free only up to its monthly allowance, so turn it off again when you are done. F1 has a daily CPU quota and unloads the app when idle (`.github/workflows/keep-warm.yml` pings it). Set a **\$1.00 Budget Alert** in Azure Cost Management.

## Zero Plaintext Secrets Checklist
- **`.env.example` / `.env`** — Only **public** OAuth identifiers and public URLs (`VITE_ENTRA_CLIENT_ID`, `VITE_ENTRA_AUTHORITY`, `VITE_ENTRA_KNOWN_AUTHORITY`, `VITE_API_BASE_URL`). Never put secrets in `VITE_*` variables.
- **`server/src/RecipeVault.WebApi/appsettings*.json`** — Contain **no keys or connection strings** (`Cosmos:Endpoint` is a public URL; local Cosmos dev authenticates via your `az login` identity using `DefaultAzureCredential`). `appsettings.Development.json` is git-ignored.
- **`infra/main.bicep`** — Contains **no `listKeys()` calls** and **no secret parameters**, and enforces `disableLocalAuth: true` on Cosmos DB and Application Insights.
- **Browser storage** — Tokens are **never** stored in `localStorage` or `sessionStorage` (`memoryStorage` only).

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

## Deploy to Azure (Keyless Bicep)

### First-time setup with the scripts

The scripts do the whole first-time setup. They discover every value at run time, are safe to re-run, preview with `-WhatIf`, and write nothing sensitive to the repository.

**Start to finish, one command.** Before running it, sign in with `az login` (to the tenant that holds your subscription) and `gh auth login`, create the repository's `production` environment, and install the Graph module (`Install-Module Microsoft.Graph.Authentication -Scope CurrentUser`). The sub-domain becomes `<sub-domain>.onmicrosoft.com`. It is permanent and must be globally unique. The script runs steps 1–4 below in order, then you run and approve the two deploy workflows:

```powershell
./scripts/setup-all.ps1 -TenantSubdomain <sub-domain>
```

If a later step fails, fix the cause and re-run it with `-TenantId <external-tenant-id>` to skip creating the tenant. The steps one at a time:

1. Create the **External ID** tenant. This deploys `infra/entra-tenant.bicep`, a preview resource type (`Microsoft.AzureActiveDirectory/ciamDirectories`), and registers that resource provider on the subscription if needed. You can create the tenant in the Entra admin center instead (**Manage tenants → Create → External**).
   ```powershell
   ./scripts/new-entra-tenant.ps1 -TenantSubdomain <sub-domain>
   ```
2. Set up sign-in in that tenant: the app registration (SPA redirect URIs, `api://<client-id>`, scope `recipes.access`, v2 tokens, admin consent, no secret) and an email-and-password user flow linked to it. The values go into the git-ignored `.env`. Needs PowerShell 7 and the `Microsoft.Graph.Authentication` module (`Install-Module Microsoft.Graph.Authentication -Scope CurrentUser`):
   ```powershell
   ./scripts/setup-entra.ps1 -TenantId <external-tenant-id> -WriteEnvFile
   ```
3. Deploy Azure and configure GitHub, signed in to the tenant that holds your subscription (`az login`) and to GitHub (`gh auth login`). This deploys `infra/main.bicep`, including the GitHub deploy identity (OIDC, trusted only for `repo:<owner>/<repo>:environment:production`, Website Contributor on the API web app only), and sets the repository variables and `production` environment secrets listed under step 3 below:
   ```powershell
   ./scripts/provision-azure.ps1
   ```
4. Add the deployed site as a sign-in redirect, then run and approve the two deploy workflows:
   ```powershell
   ./scripts/setup-entra.ps1 -TenantId <external-tenant-id> -RedirectUri https://<staticWebAppUrl>
   ```

### Manual steps (what the scripts do)

1. Create a **Microsoft Entra External ID** tenant, a **User flow** (Email one-time passcode, Email+password, or Google/social), and a **Single-page application (SPA)** app registration.
2. Deploy the infrastructure (note: **zero secret parameters needed!**). `infra/main.bicepparam` reads the Entra values from environment variables, so no value is ever written to a file in the repo; the subscription, tenant and region come from your `az login` session and the resource group. Use a region that offers Static Web Apps (for example `eastus2`), because every resource uses the resource group's region:
   ```powershell
   az login
   az group create --name rg-recipe-vault --location eastus2

   $env:RV_ENTRA_AUTHORITY = "https://<tenant-subdomain>.ciamlogin.com/<tenant-id>/v2.0"
   $env:RV_ENTRA_CLIENT_ID = "<your-spa-client-id>"
   # Optional: $env:RV_ENTRA_API_AUDIENCE = "<api-audience>" (defaults to the client ID)
   # Optional: $env:RV_GITHUB_REPOSITORY = "<owner>/<repo>" (creates the GitHub deploy identity)

   az deployment group create `
     --resource-group rg-recipe-vault `
     --parameters infra/main.bicepparam
   ```
   Leave `repositoryUrl` empty: the workflows deploy the site with its deployment token, and a repository link would need a GitHub token.
3. Deploy with GitHub Actions:
   - `.github/workflows/ci.yml` lints and builds the frontend and builds and tests the .NET API; both deploy workflows wait for it.
   - `.github/workflows/deploy-web.yml` builds the SPA and uploads only `dist/` to the Static Web App (`skip_api_build: true`).
   - `.github/workflows/deploy-api.yml` signs in to Azure with **OIDC (no stored Azure credential)**, publishes the API, deploys it to the web app, then checks `/api/health`.
   - `.github/workflows/keep-warm.yml` pings `/api/health` every 15 minutes so the F1 app is not unloaded.
   - Repository **variables** (public, inlined into the browser bundle): `VITE_API_BASE_URL` (the `apiUrl` output), `VITE_ENTRA_CLIENT_ID`, `VITE_ENTRA_AUTHORITY`, `VITE_ENTRA_KNOWN_AUTHORITY`, `VITE_ENTRA_API_SCOPE`, `AZURE_WEBAPP_NAME` (the `webAppName` output).
   - **Secrets on the `production` environment** (not repository secrets, so only jobs that pass the environment's required reviewer can read them): `AZURE_STATIC_WEB_APPS_API_TOKEN`, plus `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` for an identity with a GitHub federated credential and deploy rights on the web app. Both deploy jobs run under `environment: production`, so they read these without any workflow change.
   - **Lock the deploy identity to the `production` environment** (this matters most in a public repository). Both deploy jobs run only on a push to `main` or a manual run, under `environment: production`; nothing deploys from a pull request. Give the identity's federated credential exactly this subject, so a fork, a pull request or another branch cannot obtain Azure access:
     ```
     repo:<owner>/<repo>:environment:production
     ```
     Grant it only what the deploy needs (for example Website Contributor on the web app, not Contributor on the subscription), and add yourself as a **required reviewer** on the `production` environment so nothing deploys without your approval.
4. Add your deployed `https://<staticWebAppUrl>` as a SPA Redirect URI in your Entra External ID App Registration.
5. For a public repository, also turn on in the repository's settings: **private vulnerability reporting** (`SECURITY.md` relies on it), **secret scanning push protection**, and **approval for workflows from fork pull requests**.

The local dev sign-in bypass works only when `LocalDevAuth:Enabled` is `true` (as in `appsettings.Development.example.json`) **and** the environment is `Development` **and** the API is not running on an Azure host (`WEBSITE_SITE_NAME` unset).

## Compromise Recovery
- **Revoke a user across all devices:** In **Microsoft Entra External ID → Users → Revoke sessions** (or Microsoft Graph `POST /users/{id}/revokeSignInSessions`). Recipes stay untouched in Cosmos DB under `/userId`.
- **Signing key rotation:** Automatic via Microsoft Entra External ID's JWKS endpoint; the API's JWT bearer handler refreshes its keys when an unseen `kid` arrives.
- **No Cosmos keys exist to leak or rotate**, because `disableLocalAuth` is enabled, and there is no storage account.

## License

[MIT](LICENSE)
