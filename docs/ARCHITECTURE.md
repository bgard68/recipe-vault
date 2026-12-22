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
  tokens from storage (README, `src/api/authEntra.ts`). The cost is a sign-in after a reload, and
  sign-in through a pop-up rather than a redirect, which MSAL does not allow with memory storage.
- **Static Web Apps Free.** It serves static files with HTTPS and holds only public sign-in
  identifiers, no client secret (README).
- **React, TypeScript and Vite.** No reason was recorded; the commits only upgrade them.

## Server layers

Clean Architecture, enforced by tests (`LayerDependencyTests`, `ApplicationPortArchitectureTests`):

| Project | Holds | Depends on |
| --- | --- | --- |
| `RecipeVault.Domain` | `Recipe`, its input, rules and limits; links; timestamps | nothing |
| `RecipeVault.Application` | `RecipeService`, the per-user cap, idempotency, the store interfaces | Domain |
| `RecipeVault.Infrastructure` | Cosmos DB store, local JSON file store, sample recipes, batch limit | Application |
| `RecipeVault.WebApi` | Endpoints, sign-in, rate limiting, CORS, error handling, telemetry | Application, Infrastructure |

The web project never touches the Cosmos DB SDK, and Infrastructure never touches ASP.NET Core.
The web project also never uses the Application's store interfaces (`IRecipeRepository`,
`IIdempotencyStore`, `ISampleRecipeSource`) directly, only its services: `RecipeService`,
`IdempotentRecipeService`, `RecipePageService` (the paged list) and `UserDataService` (delete all
my data). So no endpoint can skip validation, the per-user cap, the version
checks or the Idempotency-Key protocol. A create and an import run through one flow in both
`RecipeService` and `IdempotentRecipeService` (`RecipeAddition`), so the two cannot drift apart.

**Choosing the store:** if `Cosmos:Endpoint` is set, the API uses Cosmos DB through
`DefaultAzureCredential`; otherwise the local JSON file. Both pass the same contract tests. See
[DATABASE.md](DATABASE.md).

## Web app layout

| Folder | Holds |
| --- | --- |
| `src/api` | Sign-in (`authApi.ts` over `authEntra.ts` for MSAL, `authDemo.ts` for the demo, `authLocalPreview.ts`, `authBackendProbe.ts`), the recipe API (`recipesApi.ts` over `recipesHttp.ts` and the browser-only `recipesLocal.ts`), list paging, retries, timeouts, idempotency keys, ETag tracking |
| `src/hooks` | State and actions: recipes, saving, mutations, pasting a recipe, import and export, restore, delete-all, session |
| `src/components` | The UI |
| `src/utils`, `src/types`, `src/data` | Pure helpers, types, and the sample recipes |

`src/api`, `src/utils`, `src/types` and `src/data` contain no UI code, hooks never import
components, and components reach sign-in only through `useSession` (no `src/api/auth*` module,
no MSAL); `test/architecture.test.mjs` enforces all three. Without Entra settings the app runs
in **local preview mode**: against the local API if it is running, or entirely in the browser if
not.

**The demo.** With Entra settings, `/?demo` (or "Try the demo" on the sign-in screen, which loads
that address) opens the app without an account (`src/api/authDemo.ts`). Its recipes are in their own
list in that browser's `localStorage`. It holds no token and sends nothing to the API or Microsoft,
not even the health check that wakes the API; `useSession` fixes its storage to the browser. Fonts
and recipe photos still load from their own sites. A bar says where the recipes are and offers
sign-in. A reload stays in the demo; leaving it takes `demo` out of the address. MSAL keeps accounts
only in memory, so loading `/?demo` starts the demo even for someone who was signed in a moment
before; if MSAL ever did hold an account at start-up, the account would win. Demo recipes never move
to an account by themselves: export them, sign in, then import the file.

**Privacy and terms.** `privacy.html` and `terms.html` are plain pages without scripts, built as
extra Vite inputs (`vite.config.ts`) and linked from the sign-in screen and the footer. When to
update them is in [setup](setup.md#7-set-the-privacy-and-terms-links).

The web app reads the recipe list a page at a time (`GET /api/recipes?limit=100`, then
`&continuation=<token>` until the response's `continuationToken` is null or absent, as from an
API without paging) and merges the pages and their ETags (`src/api/recipeListPages.ts`). A token
the API already sent fails the load rather than looping. The list is newest `updatedAt` first,
so a recipe edited or added on another device while the pages are read can move ahead of the
continuation and be missed until the next load; this is not detected (it would cost an extra
read on every load). "Delete all my recipes" (Account, then type `DELETE`) sends
`DELETE /api/me/data` with `X-Confirm-Delete-All: delete-all-my-recipes`, each attempt allowed
the 90-second wake-up budget; in browser-only preview it empties that user's local list. The
server deletes one recipe at a time and can stop part-way (a 429 or a timeout), so a failed
delete reloads the list to show what is left, and the success message gives a count only when
one uninterrupted request did the whole run. The delete is not sent while the app is still
waiting on a create, edit, duplicate, import or sample restore: the dialog's button waits
("Waiting for saves to finish") until they settle, so their recipes are deleted too. It waits
rather than cancelling, because a cancelled request may already have reached the server. This
narrows the race but cannot close it: a write the app gave up on (a timeout, or a 409 "still
saving") is no longer waited for and can still land after the delete, and its recipe then shows
up on the next load. A favorite or rating change is not waited for; if its recipe is gone, the
usual 404 handling removes it. The delete also waits for a list load that is still running, and
when it succeeds it cancels any load started meanwhile, so an older list cannot bring the deleted
recipes back on screen.

**While the list loads,** New Recipe, Import, Restore samples and Export are disabled: a load that
read the list before a new recipe was saved would take that recipe off the screen, and an export
would be incomplete. Export stays disabled after a failed load too, until one succeeds. After a
failed load, "Try again" waits for any save, duplicate, import or restore still running.

**Importing a backup.** The API saves at most 100 recipes from one import and refuses a body over
1 MiB, so the web app splits a backup into chunks that fit both limits (`src/utils/importPlan.ts`)
and sends them one after another (`src/hooks/useImportExport.ts`). Each chunk is all or nothing;
the file as a whole is not. A chunk refused with 413 is sent again as two halves, and a recipe too
large even alone is named in the final message. Any other failure that outlasts the retries stops
the import, and the message says how many recipes were imported. Sign-out aborts the import, but
chunks already saved stay saved. Two limits remain:

- The idempotency keys are only in the page's memory. Importing the same, unchanged file again after
  a failure adds nothing twice, but after a page reload, or once the file has been edited, it can
  duplicate recipes already saved. When the file needs a correction, the message says which recipes
  to take out first (see [RESTORE.md](RESTORE.md)).
- The 1,000-recipe cap still applies. The chunk that would pass it is refused, and the import stops
  there.

**Pasting a recipe.** The new-recipe form can be filled in from pasted text
(`src/hooks/usePasteRecipe.ts`, `src/utils/parsePastedRecipe.ts` and the `pasted*.ts` files beside
it). It reads plain text, schema.org recipe data (JSON-LD), or a page's source that holds such data.
The paste is untrusted:

- It is read in the browser. The page it came from is never fetched.
- It is never rendered as HTML: a scanner, not a DOM parser, removes tags and invisible characters,
  and the result is shown only as text.
- It is never logged. If the parser throws, only the kind of error is reported.
- A paste over 2 MB is refused, and the work on nested or very long input is capped.
- Each field is held to the API's limits (`pastedLimits.ts`; a test compares them with the API's
  code), and only https links are kept; of several, the first usable one. Notes on the form point the
  user at what to check, such as a list that was cut short or servings that were not found. They are
  not a record of everything left out. A recipe whose fields fit but which is over the API's 64 KB
  request limit gets a warning.
- A wrong value is worse than none: a time or yield it is not sure of is left out, and an ingredient
  whose amount cannot be read in full stays one line.

It only fills in the form, asking before it replaces anything the user typed. Nothing is saved until
the user checks it and presses Create Recipe.

## API

| Method | Route | Does |
| --- | --- | --- |
| GET | `/api/health` | Health check (anonymous); the `X-Store-Check` and `X-Build` headers are described below |
| GET | `/api/auth/status` | Whether sign-in is configured (anonymous) |
| GET | `/api/auth/me` | The signed-in user |
| GET | `/api/recipes` | List, with `q`, `category` and `favorite` filters, and each recipe's ETag; paged with `limit` and `continuation` (below). `q` follows the app's search box: `#tag` and `#"two words"` keep recipes with that exact tag (all of them, if several), and the rest is one phrase matched in the title, description, tags and ingredients (`RecipeSearch`). `q` over 200 characters, or `category` over 100, is a 400 (`RecipeListEndpoint`) |
| GET | `/api/recipes/{id}` | One recipe, with its ETag |
| POST | `/api/recipes` | Create; accepts `Idempotency-Key` |
| PUT | `/api/recipes/{id}` | Update; accepts `If-Match` |
| DELETE | `/api/recipes/{id}` | Delete; accepts `If-Match` |
| POST | `/api/recipes/import` | Import up to 100 recipes at once, all or nothing; accepts `Idempotency-Key` |
| POST | `/api/recipes/samples/restore` | Restore missing samples, or reset them |
| DELETE | `/api/me/data` | Delete all the user's recipes and idempotency records; needs `X-Confirm-Delete-All: delete-all-my-recipes` |

Every route except the first two requires sign-in, by a fallback policy, so a new endpoint is
protected unless it opts out. Errors are `{ "error": "..." }`. Every `/api` response is
`Cache-Control: no-store`. JSON responses are compressed with Brotli or gzip when the caller's
`Accept-Encoding` allows, at the fastest level to spare F1's CPU quota (`CompressionSetup.cs`).

**Health.** `/api/health` answers 200 with `"status": "ok"` whenever the API is up. Two headers say
more:

- `X-Store-Check`: whether the API has reached its store since it started. A check in the background
  makes up to four quick attempts (17 seconds if each fails at once, 77 at worst), and the header is
  `pending` until one gets an answer (`ok`) or all have failed (`failed`). After `failed` it asks
  again every 60 seconds until the store answers, then reports `ok`. The first answer ends the
  check, so `ok` does not show a later outage. Health requests never read the store. A long outage
  logs one error and, when the store answers, one information line (`StartupStoreCheck.cs`).
- `X-Build`: the commit SHA the API was built from, or `unknown` when the build was not given one
  (`BuildInfo.cs`).

**Request bodies.** A create, update, import or samples restore must be sent as JSON
(`application/json` or a `+json` type), or it is a 415; an anonymous caller gets the 401 first. A
body that is not valid JSON is a 400, and so is one with text that is not valid Unicode (half of a
surrogate pair, or bytes that are not UTF-8). A body over its size limit is a 413, and so is an
update whose recipe would be over 1.8 MB as stored; see [DATABASE.md](DATABASE.md#limits).

**Paging the list.** Without `limit`, `GET /api/recipes` returns every matching recipe, as it
always has, with `"continuationToken": null`. With `limit` (a whole number from 1 to 200) it
returns at most that many, newest first, with the same `storage`, `user`, `recipes` and `etags`,
and `continuationToken`: an opaque string to send back as `continuation=<token>` (with the same
`limit` and filters) for the next page, or null at the end. A page can be shorter than `limit`
and still have a next one, and the last page can be empty. The token is checked as untrusted
input: at most 2,048 characters, well formed, and issued for the same user and filters, or the
request is 400. It holds a hash of those, not the user id, and the store reads only the signed-in
user's partition whatever the token says. Cosmos DB pages with the SDK's continuation token, the
local file store by offset (`RecipePageService`, `RecipePageToken`, `CosmosRecipePages`,
`OffsetRecipePages`). Both resume a page part-way through what they read by skipping what was
already returned, so if the list changes between pages (a recipe added, edited, which moves it to
the top, or deleted), a walk can repeat or miss a recipe for each change: a client should
de-duplicate by id, and a recipe edited during a walk may be missing until the next full load.
Over a list that does not change, every recipe comes exactly once. Cosmos DB's token measures
under 200 characters on the emulator, about 250 wrapped (`CosmosRecipePagesTests`); a store token
too long to hand out would be a 503, never a list cut short.

**Deleting all data.** `DELETE /api/me/data` with the header `X-Confirm-Delete-All:
delete-all-my-recipes` (400 without it, exactly) deletes every recipe and idempotency record of
the signed-in user and nothing else, and answers `{ "deletedCount": n }`, n the recipes this call
deleted. It is safe to repeat: a second call answers 0. The samples marker stays, so the samples
do not come back on the next list. It shares the import rate limit, per address and per user,
and logs only the counts (`UserDataService`, `AccountEndpoints`, `CosmosUserDataEraser`).

## Idempotency

A request can reach the server and its reply still be lost. Retrying a create or an import must
then not save it twice.

1. The web app sends an `Idempotency-Key` (16-64 characters) with every create, duplicate and
   import request. A retry, or a second click on the same input, sends the same key. A new
   recipe's key and a duplicate's key are kept until the recipe is saved; an import has one key
   per chunk, kept until the whole file is in. After "Delete all my recipes" every key is
   forgotten, so saving the same content again is a new action. Keys are only in the page's
   memory, so a reload loses them.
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

**In the web app.** A save, a quick update, a duplicate, an import or a restore cannot be started
twice while it runs. Edit waits for a quick update (favorite or rating) of the same recipe, so the
form opens on the version that update saved and is not refused because of the user's own click. Each
list load carries a sequence number, and each session a generation counter, so a slow reply that
arrives after a newer one, or after sign-out, is dropped rather than shown. Requests are tied to
their session too: `authenticatedFetch.ts` checks it before asking for a token and before every
attempt, so a request that outlives a sign-out is never sent as the next user. When a session ends,
by sign-out or expiry, one clean-up (`useSessionEnd`, called in `App.tsx`) closes everything left
open and resets search, filters and sort order, and actions still running stop counting as busy for
the next user (`useSessionRuns`). An expiry ends the API layer's session as well, so running
requests and renewals are refused as after a sign-out, but opens no Microsoft sign-out window.

## Cancellation and timeouts

**Server.** Every endpoint passes the request's cancellation token down to Cosmos DB, to body
reading and to the file store, so a request the client abandons stops work. Two steps
deliberately ignore cancellation, because finishing them is what keeps the data consistent:

- Releasing an idempotency claim after a failed or cancelled save, so the client's retry can
  proceed.
- Marking a claim completed after the save succeeded, so a hang-up does not leave it pending.

If even those fail, a pending claim counts as abandoned after 60 seconds and can be taken over.
When the store is too busy or unavailable to mark the claim completed, the recipes are already
saved, so the request still answers with them and the API logs a warning. A repeat with the same
key gets 409 until the 60 seconds are up, then a replay of the saved result. The one exception: if
the user has deleted the saved recipes by then, that repeat saves them again.

**Web app.**

| Timeout | Value | Where |
| --- | --- | --- |
| One request attempt | 30 seconds | `src/api/retryPolicy.ts` |
| Attempts per request | 3 | same |
| Waiting for a sleeping API | 90 seconds, checked every 2-15 seconds | `src/api/apiWakeup.ts` |
| Sign-in pop-up | 5 minutes | `src/api/authEntra.ts` |

The sign-in screen does not wait for the API. Loading the page, except as the demo, sends one health
check in the background, which starts waking a sleeping API while the user signs in. If the API is still asleep
when the Microsoft pop-up finishes, the web app waits then, up to the 90 seconds above, and says
so; if it does not answer, sign-in stops with a message.

After a timeout or a dropped connection, the web app retries only requests that are safe to
repeat: `GET`, `PUT` and `DELETE` (by HTTP method; edits and deletes also carry `If-Match`), and
creates and imports that carry an idempotency key. A 502, 503 or 504 is retried on the same
terms. A 429 is retried for any request, because on this API resending one cannot apply it twice.
Usually it did no work: the rate limiter runs before the endpoint, and a throttled write saved
nothing. Delete-all can answer 429 after doing work, because it can stop part-way; it is safe to
resend, and the resend deletes what is left. A 500 is never retried. Loading the recipe list is
cancelled (request and retry waits) when a newer load starts, when delete-all succeeds,
on sign-out and when the list goes away. An import is cancelled the same way when the session
changes or the app closes. Other requests are not cancelled; a reply for an earlier
session is dropped instead. A 404 on a resent `DELETE` counts as our own earlier delete only if an
earlier attempt could have reached the endpoint (no answer, or a 502/503/504); after only 429s
the recipe was deleted elsewhere, and the user is told.

## Failures and retries

| Store says | API returns | Web app does |
| --- | --- | --- |
| Throttled (429) | 429 with `Retry-After` (after one SDK retry of at most 5 s) | Waits `Retry-After` and retries; if the server asks for more than 10 s (60 s for an import, the length of the rate-limit window), gives up and shows the error |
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

One user can also have at most 4 recipe lists (`GET /api/recipes`, paged or not) running at the
same moment (`RateLimiting:UserConcurrentLists`), because a list without `limit` holds every recipe
the user has in memory. One more gets the same JSON 429, with `Retry-After: 1`. The web app loads
its pages one after another, so it uses one per open tab.

Updates (`PUT /api/recipes/{id}`) have a cap of the same kind: at most 16 running at once per user
(`RateLimiting:UserConcurrentUpdates`), because each can hold a body of up to 1 MiB in memory. One
more gets the same 429 before its body is read, and the web app sends it again after a second. A
tab has at most one form save and one favorite or rating change per recipe in flight, so reaching
16 takes a run of quick clicks on many recipes while the store is slow. A body's buffer starts at
16 KiB and grows as bytes arrive, so a request that has sent little holds little
(`JsonBodyReader.cs`).

The client address is the rightmost `X-Forwarded-For` entry, the one App Service's front end
appends. An IPv4 client is counted per address; an IPv6 client per /64 prefix, because one host
usually holds a whole /64 and can pick a new address in it for every request; an IPv4-mapped
IPv6 address counts as the IPv4 client it is (`ClientAddressKey.cs`). If the header arrives but
is not trusted, or is trusted on App Service but an `/api` request arrives without it, the API
logs one warning (`ProxyConfigurationCheck.cs`): the first makes every caller share one budget,
the second means something reached the app around the front end and could forge the header.

## Security

- **Identity** comes only from an Entra access token whose signature, issuer, audience, lifetime
  and `recipes.access` scope check out. The user id is the token's `oid` claim (or `sub`); a token
  with neither is refused. No header a caller can set is trusted.
- **Token renewal and sign-out:** if a renewal pop-up comes back with a different account, the web
  app refuses its token, does not send the request and tells the user. If signing out of Microsoft
  fails, the sign-in screen says that the Microsoft account may still be signed in on this browser.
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
- **No local file in Azure:** on App Service (`WEBSITE_SITE_NAME` set) without
  `Cosmos:Endpoint`, the API refuses to start rather than keep recipes on the instance's disk.
  The same `AppServiceHost` check decides both this and the bypass.
- **Compression and BREACH:** responses are compressed over HTTPS too. BREACH needs a request
  that carries the victim's credentials automatically (cookies) and a secret in the response;
  the API is signed in with a bearer token the web app's script sends, has no cookies, and
  returns no tokens or keys. A cookie-authenticated endpoint or a response echoing a secret
  would have to be excluded from compression.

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
| API code (`server/`, not tests or docs) | CI once, CodeQL and secret scan; CI's Deploy API job runs after its checks pass |
| Web code (`src/`, `public/`, the HTML pages, build files) | CI once, CodeQL and secret scan; CI's Deploy web job runs after its checks pass (and after Deploy API, if the API changed too), then smoke-checks the live site |
| Tests, `e2e/`, `ci.yml` | CI, CodeQL and secret scan (`ci.yml` also runs actionlint); nothing deploys |
| Docs, `LICENSE`, `.gitignore` | Secret scan only |
| Bicep templates, `infra/bicepconfig.json` | Bicep lint and secret scan (lint fails on any warning, or if a pinned Cosmos DB value changed: no default expiry, partition key `/userId`, 1,000 RU/s cap) |
| `infra/cosmos-indexing-policy.json` | CI, Bicep lint and secret scan; nothing deploys |
| PowerShell scripts, local-only config, `dependabot.yml` | Secret scan only (nothing builds or tests them) |
| `scripts/*.sh`, `scripts/*.py` | CI and secret scan (CodeQL does not scan them) |
| `deploy-api.yml` / `deploy-web.yml` | CI, CodeQL, actionlint and secret scan; that deploy runs after CI's checks |
| Another workflow | CodeQL, actionlint and secret scan (`bicep-lint.yml` also runs itself) |

CI is the only workflow that deploys, so a push runs the checks once, never once per deploy.
When a push changes both parts, the web app deploys only after the API deploy succeeds, so the site
never goes live ahead of the API it needs. When only the web app changed, it still waits for the
Cosmos DB jobs to finish, but deploys even if one failed.
`scripts/deploy-targets.py` decides which part a push deploys, counting changes from the last
successful CI push run on `main`. Right before deploying, each deploy fails if a newer commit has
already passed CI on `main` (`scripts/deploy-guard.py`), so re-running an older run cannot put
older code over newer code. Both deploys run in the `production` environment, which only `main`
can deploy from. There is no manual approval step. A manual deploy or redeploy is a CI run with
**deploy** set; re-running an earlier run is not a redeploy (setup.md says why). The API deploy
signs in with OIDC; the web deploy still uses the Static Web Apps deployment token, a long-lived
secret, because the deploy action takes no Azure sign-in token (rotation
steps are in setup.md). Setup and the workflows are in [setup.md](setup.md).
