# Architecture

[Back to the main README](../README.md)

RecipeVault is a single-page web app and an API, on Azure free tiers, with no stored secret
anywhere. This page covers how the parts fit, why each was chosen, and how the app stays
correct when requests repeat, race, time out or are cancelled, and when an account is
compromised.

## The parts

```mermaid
flowchart LR
    U[Browser: React SPA] -- "sign-in pop-up (PKCE)" --> E[Entra External ID]
    E -- "access token, kept in memory" --> U
    U -- "HTTPS + Bearer token" --> A[ASP.NET Core API<br/>App Service F1]
    A -- "managed identity, RBAC<br/>(no keys)" --> C[(Cosmos DB for NoSQL<br/>container Recipes, /userId)]
    S[Static Web Apps Free] -- "serves the SPA" --> U
    G[GitHub Actions] -- "OIDC, no stored Azure credential" --> A
    G -- "deploy token" --> S
```

| Part | What it is | Free tier |
| --- | --- | --- |
| Web app | React 19, TypeScript, Vite, MSAL 5 | Static Web Apps Free |
| Sign-in | Microsoft Entra External ID | Free up to 50,000 monthly active users |
| API | ASP.NET Core on .NET 11 | App Service F1 |
| Database | Azure Cosmos DB for NoSQL | Free tier: 1,000 RU/s and 25 GB |
| CI/CD | GitHub Actions | Free for public repositories |

## Why this stack

The goal was a personal app that costs nothing to run and holds no secret that could leak. Each
choice below is marked with where its reason is recorded.

- **Cosmos DB for NoSQL.** It has a permanent free tier (1,000 RU/s and 25 GB), and its keys can
  be switched off at the platform level (`disableLocalAuth`), so the API reaches it only with its
  managed identity and RBAC; there is no connection string to leak (README, `infra/main.bicep`).
  A recipe is naturally one JSON document - a title, lists of ingredients and steps, tags - so it
  is stored as one, through the Cosmos DB SDK with no ORM (README). Continuous backup and a
  delete lock protect the data (`infra/main.bicep`).
  - *Partition key `/userId`:* every read and write is for the signed-in user, so each user is
    one logical partition. Queries never cross partitions, one user's data is isolated by
    construction, and an import or restore can be one transactional batch, which only works
    inside a partition. (This reasoning follows from the design; it was not written down at the
    time.)
- **ASP.NET Core on App Service F1.** The API began as Azure Functions. It moved to an ASP.NET
  Core app on F1 to match the owner's other APIs, in Clean Architecture like the owner's other
  repositories, and because only the Functions host needed a storage account (commits `9292473`,
  `99686c5`). F1 is free but has a daily CPU quota and unloads when idle, which shaped the rate
  limits, the trimmed deploy package and the 90-second wake-up wait.
- **Entra External ID.** Sign-up, sign-in, password and passcode handling, MFA and signing-key
  rotation are Microsoft's, so the app stores no password and handles none (README). Free up to
  50,000 monthly active users.
- **MSAL with in-memory token storage.** Tokens live only in the page's memory, never in
  `localStorage` or `sessionStorage`, so a script injected into the page later cannot read old
  tokens from storage (README, `src/api/authApi.ts`). The cost is a sign-in after a reload, and
  sign-in through a pop-up rather than a redirect, which MSAL does not allow with memory storage.
- **Static Web Apps Free.** It serves static files with HTTPS and holds only public sign-in
  identifiers, no client secret (README).
- **React, TypeScript and Vite.** No reason was recorded; the commits only upgrade them.

## Server layers

Clean Architecture, enforced by tests (`LayerDependencyTests`):

| Project | Holds | Depends on |
| --- | --- | --- |
| `RecipeVault.Domain` | `Recipe`, its input, rules and limits; links; timestamps | nothing |
| `RecipeVault.Application` | `RecipeService`, the per-user cap, idempotency, the store interfaces | Domain |
| `RecipeVault.Infrastructure` | Cosmos DB store, local JSON file store, sample recipes, batch limit | Application |
| `RecipeVault.WebApi` | Endpoints, sign-in, rate limiting, CORS, error handling, telemetry | Application, Infrastructure |

The web project never touches the Cosmos DB SDK, and Infrastructure never touches ASP.NET Core.

**Choosing the store:** if `Cosmos:Endpoint` is set, the API uses Cosmos DB through
`DefaultAzureCredential`; otherwise the local JSON file. Both pass the same contract tests. See
[DATABASE.md](DATABASE.md).

## Web app layout

| Folder | Holds |
| --- | --- |
| `src/api` | MSAL setup (`authApi.ts`), the API client, retries, timeouts, idempotency keys, ETag tracking |
| `src/hooks` | State and actions: recipes, saving, mutations, import and export, restore, session |
| `src/components` | The UI |
| `src/utils`, `src/types`, `src/data` | Pure helpers, types, and the sample recipes |

`src/api`, `src/utils`, `src/types` and `src/data` contain no UI code, and hooks never import
components; `test/architecture.test.mjs` enforces both. Without Entra settings the app runs in
**local preview mode**: against the local API if it is running, or entirely in the browser if not.

## API

| Method | Route | Does |
| --- | --- | --- |
| GET | `/api/health` | Health check (anonymous) |
| GET | `/api/auth/status` | Whether sign-in is configured (anonymous) |
| GET | `/api/auth/me` | The signed-in user |
| GET | `/api/recipes` | List, with `q`, `category` and `favorite` filters, and each recipe's ETag |
| GET | `/api/recipes/{id}` | One recipe, with its ETag |
| POST | `/api/recipes` | Create; accepts `Idempotency-Key` |
| PUT | `/api/recipes/{id}` | Update; accepts `If-Match` |
| DELETE | `/api/recipes/{id}` | Delete; accepts `If-Match` |
| POST | `/api/recipes/import` | Import up to 100 recipes at once, all or nothing; accepts `Idempotency-Key` |
| POST | `/api/recipes/samples/restore` | Restore missing samples, or reset them |

Every route except the first two requires sign-in, by a fallback policy, so a new endpoint is
protected unless it opts out. Errors are `{ "error": "..." }`. Every `/api` response is
`Cache-Control: no-store`.

## Idempotency

A request can reach the server and its reply still be lost. Retrying a create or an import must
then not save it twice.

1. The web app sends an `Idempotency-Key` (16-64 characters) with every create, duplicate and
   import. It keeps one key per form input: a retry, or a second click on the same input, sends
   the same key; a success starts a new one.
2. The API claims the key by writing an idempotency record **create-only**. Cosmos DB lets only
   one writer create it; the other gets a conflict.
3. What a repeat gets back depends on the record:

   | Record | Response |
   | --- | --- |
   | Completed, same request | The saved recipes as they are now, with `Idempotent-Replayed: true` (a recipe deleted since is left out of a replayed import; a replayed create of a deleted recipe is 404) |
   | Same key, different body | 422 |
   | Still running (under 60 s) | 409; the client retries |
   | Running for over 60 s (abandoned) | Taken over by compare-and-swap, and run |

4. The new recipes' ids are derived from the user, the operation, the key and a hash of the
   request body, and written create-only, so even if the record were lost, a repeat could not
   create a second copy. Because the body is part of the id, reusing an expired key with a
   different body makes new recipes rather than colliding with the old ones.
5. Records expire after 24 hours (Cosmos DB `ttl`). Only a SHA-256 of the key is stored.

Edits and deletes need no key: repeating them is already safe, guarded by `If-Match`.

## Concurrency and race conditions

**Two edits to one recipe.** Every recipe has an ETag (Cosmos DB's `_etag`). Edits and deletes
send it as `If-Match`, and Cosmos DB refuses the write if the recipe changed since. The API
answers **412** with the current ETag, and the web app shows a dialog: keep my changes (resend
with the new ETag) or load theirs. If our own retried request is what changed the recipe, the
web app recognises that and treats it as saved.

**Updates without If-Match** re-read the recipe and re-apply the change, up to three times, if
another write lands in between; after that, 409. A recipe deleted in the meantime stays deleted.

**All or nothing.** Imports, sample restores and first-time sample seeding are one transactional
batch in the user's partition. Two first sign-ins at once both try to create the samples marker
in the same batch; one wins, the other writes nothing.

**The per-user cap** (1,000 recipes) counts and then writes, without a transaction, so requests
racing at the cap can pass it by what those requests add. It bounds storage; it is not an exact
quota. The count runs before every create and import; it is one single-partition `COUNT` query.
Measured on the Cosmos DB emulator on 2026-12-21 (emulator figures, not the service's): 2.80 RU at
0 recipes, 3.19 RU at 100 and 3.19 RU at 1,000, one request each. `CosmosCountChargeTests` repeats
the measurement on every emulator run, prints the figures to its test output, and fails only if
the count passes 100 RU.

**Local file store.** A lock per file serialises each read-modify-write, and every write goes to a
temporary file that then replaces the real one.

**In the web app.** A save, a quick update, a duplicate or a restore cannot be started twice
while it runs. Each list load carries a sequence number, and each session a generation counter,
so a slow reply that arrives after a newer one, or after sign-out, is dropped rather than shown.

## Cancellation and timeouts

**Server.** Every endpoint passes the request's cancellation token down to Cosmos DB, to body
reading and to the file store, so a request the client abandons stops work. Two steps
deliberately ignore cancellation, because finishing them is what keeps the data consistent:

- Releasing an idempotency claim after a failed or cancelled save, so the client's retry can
  proceed.
- Marking a claim completed after the save succeeded, so a hang-up does not leave it pending.

If even those fail, a pending claim counts as abandoned after 60 seconds and can be taken over.

**Web app.**

| Timeout | Value | Where |
| --- | --- | --- |
| One request attempt | 30 seconds | `src/api/retryPolicy.ts` |
| Attempts per request | 3 | same |
| Waiting for a sleeping API | 90 seconds, checked every 2-15 seconds | `src/api/apiWakeup.ts` |
| Sign-in pop-up | 5 minutes | `src/api/authApi.ts` |

After a timeout or a dropped connection, the web app retries only requests that are safe to
repeat: `GET`, `PUT` and `DELETE` (by HTTP method; edits and deletes also carry `If-Match`), and
creates and imports that carry an idempotency key. A 502, 503 or 504 is retried on the same
terms. A 429 is retried for any request, because on this API a throttled request did no work: the
rate limiter runs before the endpoint, and a throttled import or restore is one batch that saved
nothing. A 500 is never retried. A stale reply is dropped by sequence number rather than aborted; the web app does not
cancel requests when a component goes away.

## Failures and retries

| Store says | API returns | Web app does |
| --- | --- | --- |
| Throttled (429) | 429 with `Retry-After` (after one SDK retry of at most 5 s) | Waits `Retry-After` and retries; if the server asks for more than 10 s, gives up and shows the error |
| Timeout or unavailable | 503 | Retries with capped, jittered backoff, if safe to repeat |
| Anything else | 500, logged | Shows the error; no retry |

Rate limits are per client address: 120 requests a minute, and 10 imports or restores a minute.
They protect F1's daily CPU quota. The address limit runs before sign-in, so a flood is refused
before any token is checked. A second limit, with the same budgets, runs after sign-in and counts
per signed-in user (the `oid` or `sub` id), so one account spread over many addresses gets no
more than one address would. A request needs budget left under both; anonymous requests are
held to the address limit alone. Both answer with the same JSON 429 and `Retry-After`, and the
user id is only an in-memory counter key, never logged. Settings: `RateLimiting:PermitsPerMinute`,
`ImportsPerMinute`, `UserPermitsPerMinute`, `UserImportsPerMinute` (`RateLimitingSetup.cs`).

## Security

- **Identity** comes only from an Entra access token whose signature, issuer, audience, lifetime
  and `recipes.access` scope check out. The user id is the token's `oid` claim (or `sub`); a token
  with neither is refused. No header a caller can set is trusted.
- **Isolation:** every query and read is scoped to the signed-in user's partition, so one user
  cannot reach another's recipes.
- **No secrets:** Cosmos DB keys are disabled; the API uses its managed identity; deploys use
  GitHub OIDC; the one deploy token lives in a secret on the `production` environment, which
  only `main` can use. See the [README](../README.md#zero-plaintext-secrets-checklist).
- **Input:** sizes, counts, ranges and link schemes are checked at the API boundary; request
  values are sanitised before logging; the web app has no HTML-injection sinks (enforced by a
  test) and a strict Content-Security-Policy.
- **The local sign-in bypass** needs the Development environment, an explicit setting and no
  Azure host, all three.

Report a vulnerability through [SECURITY.md](../SECURITY.md).

## When an account is compromised

The app holds no passwords, so a compromised account means someone else can sign in as the user,
or holds a token of theirs.

**What an attacker could have done:** anything the user can do to their own recipes — read and
export them all, edit or delete them, and import new ones up to the 1,000-recipe cap. Nothing
outside that user's partition.

1. **Stop new sign-ins and token renewals.** In the Entra admin center for the External ID
   tenant: **Users > (the user) > Revoke sessions**, or Microsoft Graph
   `POST /users/{id}/revokeSignInSessions`. That invalidates the user's refresh tokens, so the web
   app's silent renewal fails and a new sign-in is needed. Then reset the user's password or
   sign-in method, or block sign-in (in the admin center, or Graph: set `accountEnabled` to
   `false`).
2. **Know what revocation does not do.** The API checks each token's signature and lifetime (with
   60 seconds of clock skew), but does not look up revocation, so an access token already issued
   keeps working until it expires. How long that is depends on the tenant; see Microsoft's
   [access token lifetime](https://learn.microsoft.com/entra/identity-platform/access-tokens#token-lifetime)
   docs. Tokens are kept only in browser memory, so they are not left behind in storage.
3. **Repair the data.** Everything the user owns is in their partition: `/userId` is the token's
   `oid` claim, or `sub` if a token had no `oid`, so look under whichever the user's data was saved
   with. Continuous backup restores the **whole Cosmos DB account** to any point in the last 7
   days, **into a new account**. Then:
   - Create the restored account in the app's one resource group (`rg-recipevaultapp`), never a
     second group.
   - It is billed: a subscription gets only one free-tier account, and the live app's has it.
   - Copy back **only that user's partition**, so other users' changes since then are not rolled
     back.
   - Delete the restored account once the copy is done.

   The delete lock stops the live database itself being deleted.
4. **Contain abuse while it happens.** Per-address and per-user rate limits and the 1,000-recipe cap bound
   what one client can do; the 1.8 MB batch limit bounds one import.

**Signing keys** rotate automatically: Entra publishes them, and the API's token handler fetches
a new key when it sees one it does not know. **Cosmos DB keys** do not exist, so there is nothing
to rotate.

## Deployment

| Change | Runs |
| --- | --- |
| API code (`server/`, not tests or docs) | CI, then Deploy API if it passes |
| Web code (`src/`, `public/`, build files) | CI, then Deploy web if it passes |
| Docs, `LICENSE`, `.gitignore` | Secret scan only |
| `infra/`, PowerShell scripts, local-only config, `dependabot.yml` | Secret scan only (nothing builds or tests them) |
| `scripts/cosmos-tests-in-batches.sh` | CI and secret scan (CodeQL does not scan shell) |
| A workflow other than CI | CodeQL and secret scan; a deploy workflow also runs that deploy, which runs CI first |

Both deploys run in the `production` environment, which only `main` can deploy from. There is
no manual approval step. Setup and the workflows are in [setup.md](setup.md).
