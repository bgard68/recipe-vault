# RecipeVault

A personal recipe web app designed with a **zero-secret, keyless Azure architecture** — **no passwords, no API keys, no connection strings, and no tokens** are stored in plaintext in docs, `.env`, `local.settings.json`, Bicep templates, app settings, or browser storage.

## Zero-Secret Security Architecture

| Layer | Service | How secrets are eliminated |
| --- | --- | --- |
| **User Login & Token Rotation** | **Microsoft Entra External ID** (50,000 MAU/mo free) | Handles sign-up, email passcode/password/social login, MFA, and auto-rotated RS256 JWKS signing keys. Zero passwords exist in your app or DB. |
| **Browser Token Handling** | **MSAL (`@azure/msal-browser`)** | Uses `cacheLocation: 'memoryStorage'` — tokens live **strictly in RAM** and are never written to `localStorage` or `sessionStorage`. |
| **Frontend Hosting** | **Azure Static Web Apps (Free)** | Static assets + SSL only; holds only public OAuth identifiers (no client secret). |
| **API Runtime** | **Azure Functions Flex Consumption (FC1)**, Node 22 (free monthly grant; check current pricing) | Uses a **System-Assigned Managed Identity** (`DefaultAzureCredential`). Validates Entra RS256 JWTs against live JWKS using Node built-in `crypto`. |
| **Database** | **Azure Cosmos DB for NoSQL (Free Tier)** | `disableLocalAuth: true` **disables primary/secondary keys at the platform level**. Access is granted solely via Cosmos DB RBAC (**Built-in Data Contributor**) to the Function App's Managed Identity. One container: `Recipes` (`/userId`). |
| **Host Storage** | **Azure Storage (`Standard_LRS`)** | `allowSharedKeyAccess: false` **disables storage account keys**. Connected via identity-based `AzureWebJobsStorage__accountName` + RBAC roles. |

> **Honest Free Tier cost note:** Static Web Apps Free, Entra External ID (≤50k MAU), Cosmos DB Free Tier (1,000 RU/s & 25 GB), and Functions Consumption (≤1M exec/mo) are **\$0/mo**. The minimal Storage account required by standalone Functions Consumption is typically pennies/month (`Standard_LRS`), or covered by Azure Free Account credits. Set a **\$1.00 Budget Alert** in Azure Cost Management.

## Zero Plaintext Secrets Checklist
- **`.env.example` / `.env`** — Only **public** OAuth identifiers and public URLs (`VITE_ENTRA_CLIENT_ID`, `VITE_ENTRA_AUTHORITY`, `VITE_ENTRA_KNOWN_AUTHORITY`, `VITE_API_BASE_URL`). Never put secrets in `VITE_*` variables.
- **`api/local.settings.example.json`** — Contains **no keys or connection strings** (`COSMOS_ENDPOINT` is a public URL; local Cosmos dev authenticates via your `az login` identity using `DefaultAzureCredential`).
- **`infra/main.bicep`** — Contains **no `listKeys()` calls**, **no secret parameters**, and enforces `disableLocalAuth: true` + `allowSharedKeyAccess: false`.
- **Browser storage** — Tokens are **never** stored in `localStorage` or `sessionStorage` (`memoryStorage` only).

## Local Quick Start (no Azure setup required)
```powershell
cd C:\dev\recipe-vault
npm install
npm run build
npm run dev
```
Without Entra configured, the app opens a **Local Preview Mode** (sample recipes only, no credentials or tokens).

### Run the local Functions API (keyless)
1. Copy `api/local.settings.example.json` to `api/local.settings.json`.
   - Leave `COSMOS_ENDPOINT` blank to use local JSON file storage (`api/.data/recipes.json`).
   - Or set `COSMOS_ENDPOINT` to your Cosmos URL and run `az login` so `DefaultAzureCredential` authenticates without any key!
2. Install, build, and start:
   ```powershell
   npm run api:install
   npm --prefix api run build
   npm run api:start
   ```
3. In a second terminal:
   ```powershell
   npm run dev
   ```

## Deploy to Azure (Keyless Bicep)

1. Create a **Microsoft Entra External ID** tenant, a **User flow** (Email one-time passcode, Email+password, or Google/social), and a **Single-page application (SPA)** app registration.
2. Deploy the infrastructure (note: **zero secret parameters needed!**):
   ```powershell
   az login
   az group create --name rg-recipe-vault --location eastus2

   az deployment group create `
     --resource-group rg-recipe-vault `
     --template-file infra/main.bicep `
     --parameters `
       appName=recipe-vault `
       entraAuthority="https://<tenant-subdomain>.ciamlogin.com/<tenant-id>/v2.0" `
       entraClientId="<your-spa-client-id>"
   ```
3. Deploy with GitHub Actions (one deployment path: the API is a standalone Flex Consumption Function App, never Static Web Apps' built-in API):
   - `.github/workflows/ci.yml` builds the frontend and runs the API tests; both deploy workflows wait for it.
   - `.github/workflows/deploy-web.yml` builds the SPA and uploads only `dist/` to the Static Web App (`skip_api_build: true`).
   - `.github/workflows/deploy-api.yml` signs in to Azure with **OIDC (no stored Azure credential)**, deploys `api/`, then checks `/api/health`.
   - Repository **variables** (public, inlined into the browser bundle): `VITE_API_BASE_URL` (the `functionAppUrl` output), `VITE_ENTRA_CLIENT_ID`, `VITE_ENTRA_AUTHORITY`, `VITE_ENTRA_KNOWN_AUTHORITY`, `VITE_ENTRA_API_SCOPE`, `AZURE_FUNCTIONAPP_NAME`.
   - Repository **secrets**: `AZURE_STATIC_WEB_APPS_API_TOKEN`, plus `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` for an identity with a GitHub federated credential and deploy rights on the Function App.
4. Add your deployed `https://<staticWebAppUrl>` as a SPA Redirect URI in your Entra External ID App Registration.

The local dev sign-in bypass works only when `LOCAL_DEV_AUTH_BYPASS=true` **and** `AZURE_FUNCTIONS_ENVIRONMENT=Development` (both in `api/local.settings.example.json`) **and** the API is not running on an Azure host.

## Compromise Recovery
- **Revoke a user across all devices:** In **Microsoft Entra External ID → Users → Revoke sessions** (or Microsoft Graph `POST /users/{id}/revokeSignInSessions`). Recipes stay untouched in Cosmos DB under `/userId`.
- **Signing key rotation:** Automatic via Microsoft Entra External ID's JWKS endpoint; the Functions verifier auto-refreshes when an unseen `kid` arrives.
- **No Cosmos or Storage keys exist to leak or rotate**, because both `disableLocalAuth` and `allowSharedKeyAccess` are disabled.

## Optional cleanup
You can delete the unused stub left over from the earlier custom-auth draft:
```powershell
Remove-Item -Path "C:\dev\recipe-vault\api\src\authStore.ts" -ErrorAction SilentlyContinue
```
