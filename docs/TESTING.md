# Testing

[Back to the main README](../README.md)

**1,559 tests** across nine suites, run in CI on every change to code, tests or CI's own workflow.
Tests are the specification: a failing test means the code is wrong until shown otherwise, and
no test is weakened, skipped or moved out of a blocking check without the owner's approval.

## Suites

| Suite | Framework | Tests run | Needs | What it covers |
| --- | --- | --- | --- | --- |
| `server/tests/RecipeVault.UnitTests` | xUnit | 370 | nothing | Domain rules, the service layer, the local file store, idempotency, failure mapping, architecture rules, the Cosmos DB indexing policy covering every query |
| `server/tests/RecipeVault.ApiTests` | xUnit, ASP.NET Core test host | 440 | nothing | Every endpoint over HTTP: auth, Entra tokens, conditional requests, idempotency keys, limits, request bodies, rate limiting, errors, CORS, the start-up store check |
| `server/tests/RecipeVault.CosmosTests` | xUnit | 103 | Cosmos DB emulator (Docker) | The Cosmos DB store against the real emulator: contract, versions, limits, idempotency, sample seeding, the cap's count charge, paging, deleting all of a user's data |
| `test/*.test.mjs` | Node test runner | 569 | nothing | Web app: API client, sign-in, retries, timeouts, idempotency keys, import, conflicts, hooks, components, accessibility, architecture rules |
| `e2e/recipes.spec.ts` | Playwright (Chromium) | 10 | nothing (starts its own API and site) | The real UI against the real API, end to end |
| `scripts/test_deploy_targets.py` | Python unittest | 12 | Python | Which part of the app a push deploys (`scripts/deploy-targets.py`) |
| `scripts/test_deploy_guard.py` | Python unittest | 16 | Python, git | That a deploy never replaces newer code that already succeeded (`scripts/deploy-guard.py`) |
| `scripts/test_trx_only_connection_errors.py` | Python unittest | 31 | Python | That a Cosmos DB test batch is retried only for an emulator fault (`scripts/trx-only-connection-errors.py`) |
| `scripts/test_cosmos_batches.py` | Python unittest | 8 | Python, bash | That CI's Cosmos DB jobs together run every test class exactly once, and a failed or empty batch fails its job (`scripts/cosmos-tests-in-batches.sh`, `ci.yml`) |

Counts are the tests each suite ran locally on 2026-12-22, except the Cosmos DB suite: its count is
taken from the source, not from a local run, and CI runs it (see [In CI](#in-ci)). A test with
several inputs counts once per input when it runs, but `dotnet test --list-tests` lists some of
those tests once, so it shows fewer (342 and 432 for the first two).

## Run them

| What | Command |
| --- | --- |
| API unit and HTTP tests | `npm run api:test` (same as `dotnet test server/RecipeVault.slnx`) |
| Web tests | `npm test` |
| Lint (zero warnings) | `npm run lint` |
| Type-check | `npm run typecheck` |
| End to end | `npx playwright install chromium` once, then `npm run test:e2e` |
| Cosmos DB tests | see [setup](setup.md#run-the-cosmos-db-tests) |

The Cosmos DB tests are not in `server/RecipeVault.slnx`, so the normal run needs no emulator.
Without the emulator they **fail** with instructions; they never skip, so a missing emulator can
never read as a pass.

## What each layer proves

### Unit tests (`RecipeVault.UnitTests`)

| Area | Classes |
| --- | --- |
| Domain rules | `RecipeBuilderTests`, `RecipeLinkTests`, `RecipeTextLimitsTests` |
| Limits | `RecipeLimitTests`, `RecipeBatchLimitTests` |
| Service | `RecipeServiceTests`, `RecipeServiceConditionalTests`, `RecipeServiceConcurrencyTests`, `RecipeServiceSampleTests`, `RecipeSearchTests` |
| Idempotency | `IdempotencyKeyTests`, `IdempotentRecipeServiceTests`, `LocalFileIdempotencyTests` |
| Store contract | `InMemoryRecipeRepositoryContractTests`, `LocalFileRecipeRepositoryContractTests` |
| Local file store | `LocalFileRecipeRepositoryTests`, `LocalFileVersionsAndCountTests` |
| Cosmos DB failure mapping (no emulator) | `CosmosStoreFailuresTests`, `CosmosBatchExceptionTests`, `CosmosClientOptionsFactoryTests` |
| Architecture | `LayerDependencyTests`, `ApplicationPortArchitectureTests`, `EmptyCatchArchitectureTests` |
| Test setup | `CosmosTestTraitTests` (every Cosmos DB test class has the category CI selects by, so none is left out unnoticed) |

### API tests (`RecipeVault.ApiTests`)

The whole API runs in-process over HTTP, with an in-memory store (`LocalFileStoreEndpointTests` uses
the real local file store).

| Area | Classes |
| --- | --- |
| Sign-in | `AuthBypassTests`, `AuthorizationTests`, `EntraJwtTests` |
| Endpoints | `RecipeEndpointTests`, `SampleRecipeEndpointTests`, `LocalFileStoreEndpointTests` |
| Concurrency | `ConditionalRequestTests`, `ETagsInListTests` |
| Idempotency | `IdempotencyKeyTests`, `KeyLeftPendingTests` (a saved create or import answers 201 even if its key could not be marked completed) |
| Limits and input | `RecipeLimitEndpointTests`, `BodyLimitTests`, `JsonBodyBufferTests`, `LargeRecipeUpdateTests`, `NonFiniteNumberTests`, `JsonContentTypeTests` (415), `InvalidTextBodyTests` (text that is not valid Unicode) |
| Resilience | `StoreFailureTests`, `RateLimitingTests`, `ConcurrentListLimitTests`, `ConcurrentUpdateLimitTests`, `ErrorHandlingAndCorsTests`, `StartupStoreCheckTests` (the health headers) |

### Cosmos DB tests (`RecipeVault.CosmosTests`)

| Class | Cases |
| --- | --- |
| `CosmosRecipeRepositoryContractTests` (the same contract as the other stores) | 18 |
| `CosmosRecipeRepositoryTests` | 16 |
| `CosmosIdempotencyTests` | 11 |
| `CosmosVersionsAndLimitsTests` | 7 |
| `SampleSeedingTests` | 13 |
| `CosmosCountChargeTests` (the cap's count, in RU) | 1 |
| `CosmosRecipePagesTests` (the paged list and its continuation tokens) | 20 |
| `CosmosPagingAndErasureContractTests` (paging and delete-all, the same contract as the other stores) | 17 |

Each run creates its own database (`rv-tests-<guid>`) and deletes it afterwards.

### Web tests (`test/`)

API client and resilience (`retryPolicy`, `requestTimeout`, `apiWakeup`, `idempotency`,
`concurrency`, `errors`, `tokenExpiry`), hooks (`useRecipes`, `useRecipeMutations`,
`useRestoreSamples`, `useDialogFocus`), components (`recipeFormModal`, `saveConflictDialog`,
`restoreSamplesModal`, `openForm`), pure logic (`buildRecipeInput`, `recipeFilters`,
`recipeSanitize`, `format`), and guards (`sampleRecipes` keeps the web copy of the samples equal
to the API's; `checkProductionBuild` keeps test-only paths out of the production bundle;
`startApiGuard` stops the end-to-end API starter deleting any folder but its own temp folder).

Sign-in, import, list loading and accessibility:

| File | What it checks |
| --- | --- |
| `authEntra` | With a fake MSAL client: tokens stay in memory, the API gets the access token and never the ID token, renewal falls back to a pop-up, and a renewal that returns another account, or ends after sign-out, is refused and nothing is sent |
| `useSession` | Replies meant for an earlier session can be told apart, a failed Microsoft sign-out is shown, and the sign-in screen does not wait for the API |
| `accessibility` | Errors are announced, and form errors are scrolled into view; the fields it checks have names; filter pills and rating stars say which one is on |
| `importPlan` | How a backup is split (100 recipes, 1 MiB), and what the user is told at the end |
| `importInChunks` | The import against a scripted server with the real limits: a big backup arrives whole, a second try with the same file saves nothing twice, a refused entry's message says which recipes to take out, a 413 halves the chunk, and sign-out stops it and frees the next session |
| `sessionOwnership`, `sessionChangeInHooks` | A request belongs to the session it started in: it is never sent or resent with the next user's token, and its errors are not shown to them |
| `sessionExpiry`, `sessionExpiryBusy` | When a session ends, nothing the last user left open can be seen or saved by the next one, no action stays busy for them, and search and filters are reset; a late renewal or save is refused, signing in again works at once, and a token renewal closes nothing |
| `duplicateKeys` | A duplicate or a new recipe keeps its key until it is saved, delete-all forgets the keys, and which recipes have a quick update running |
| `listLoadGuards` | Delete-all sends nothing while the list loads and cancels a running load when it succeeds; an import waits out a 60-second `Retry-After`; a long message stays on screen longer, and an older message's timer never removes it |
| `appListLoading` | The real app: what is disabled while the list loads or after a failed load, "Try again" waiting for an import, and Edit waiting for a favorite change |

The demo, pasting a recipe, and the legal pages:

| File | What it checks |
| --- | --- |
| `demoMode` | The demo sends nothing to the API or Microsoft, an account MSAL already holds at start-up (scripted with a fake client) wins over its link, and demo and account recipes never mix |
| `demoLocalPreview` | Without Entra settings the demo link changes nothing |
| `parsePastedRecipe` | Reading JSON-LD, page source and plain text; each limit is the API's own, and going over one gives a warning |
| `parsePastedRecipeHostile` | Hostile pastes: markup, invisible characters, bad links, deep nesting and huge input give plain text within the limits, or a refusal, and stay fast |
| `parsePastedRecipeValues` | Ingredient lines, times and servings as sites write them give the right value or none, stay right when doubled, and no step is lost because it looks like a label |
| `pasteRecipe` | The form: nothing is saved before Create Recipe, typed values are replaced only after a yes, a failure keeps the text, and the paste is not logged |
| `ingredientOrder` | Moving an ingredient up or down: the row keeps its values, id and focus, the new position is announced, and the order shown is the order saved |
| `demoWording` | The delete-all and restore-samples dialogs speak of the demo in the demo, and keep their wording for a signed-in user |
| `legalPages` | `privacy.html` and `terms.html` have no scripts or inline styles, load only their own stylesheet, hold no email address and are part of the build |

### End to end (`e2e/`)

Playwright drives Chromium against the real API (local file store, in a temp folder) and the
real Vite site. The ten journeys: samples shown; create, edit and delete, each surviving a
reload; clearing the photo and source links; favourite and rating saved; search by title and by
tag; importing a JSON file; restoring a deleted sample; and a save from a stale page not
overwriting a newer edit.

## Architecture tests

These fail the build when the structure drifts:

- **Server layers** (`LayerDependencyTests`): Domain depends on nothing; Application only on
  Domain; Infrastructure not on ASP.NET Core or the web project; the web project not on the
  Cosmos DB SDK.
- **Services, not ports** (`ApplicationPortArchitectureTests`): the web project uses no
  Application interface (`IRecipeRepository`, `IIdempotencyStore`, `ISampleRecipeSource`, or one
  added later) directly, read from its compiled metadata; only the Application's services.
- **No silent catch** (`EmptyCatchArchitectureTests`): no empty `catch` in server code without a
  comment saying why.
- **Web layers** (`test/architecture.test.mjs`): `src/api`, `src/utils`, `src/types` and
  `src/data` have no UI code, and hooks do not import components.
- **No HTML or code injection sinks** in the web app: no `innerHTML`, `outerHTML`,
  `insertAdjacentHTML`, `dangerouslySetInnerHTML`, `document.write`, `eval`, `new Function` or
  string timers.

Each rule is also run against code that breaks it, to prove the check can fail.

## In CI

| Job | Runs | Blocks |
| --- | --- | --- |
| Frontend | lint, web tests, type-check, build, and a check that the production bundle has no test path | Yes |
| API | build (warnings are errors) and the unit and API tests | Yes |
| Browser E2E | Playwright | Yes; gates both deploys |
| Cosmos DB, blocking | 101 emulator tests in five batches, each a job of its own with a fresh emulator, side by side; a batch that failed only from an emulator fault (a dropped connection, a thrown 408 timeout, or a crash Docker reports) runs once more. Each job first runs the 31 tests of that retry rule and the tests of the batch split (`scripts/test_cosmos_batches.py`). One required check, `API Cosmos DB tests (emulator, blocking)`, combines the five results | Yes; gates Deploy API |
| Cosmos DB, large batch | the 2 `EmulatorLargeBatch` tests | No: reports only |
| Decide what to deploy | the tests of the deploy rule (`scripts/test_deploy_targets.py`) and of the stale-deploy guard (`scripts/test_deploy_guard.py`), then, on `main`, which part to deploy | Yes |

CI is also the deploy pipeline: its Deploy API job runs only after Frontend, API, Browser E2E and
Cosmos DB (blocking) pass for the same commit, and its Deploy web job after Frontend, API and
Browser E2E, and after Deploy API succeeds if the API changed too. The Cosmos DB jobs keep
every batch's logs as an artifact for 90 days. Why the emulator tests run in batches and why two
of them do not block is in [setup](setup.md#why-the-emulator-tests-are-run-this-way) and
[LESSONS-LEARNED.md](LESSONS-LEARNED.md#ci-and-testing).

`cosmos-soak.yml` (started by hand) runs the Cosmos DB tests 20 times at once to measure how
often the emulator fails.

`actionlint.yml` runs only when a workflow file changes: actionlint 1.7.12 (pinned by digest),
with the shellcheck and pyflakes in its image checking every `run:` step. Any finding fails it.

## What is not covered, and why

- **The live Cosmos DB service.** Tests run against Microsoft's emulator, which has failures the
  service does not. The two large-batch tests are checked against the emulator in a non-blocking
  job, and the same rules are checked without it.
- **Real Entra sign-in.** API tests sign their own tokens with a test key and check every
  validation rule; the web tests use a fake MSAL client; the end-to-end tests use the local
  sign-in bypass. Signing in through Microsoft is checked by hand after setup.
- **The demo and pasting a recipe in a real browser.** The web tests cover both; the Playwright
  tests do not. The demo needs Entra settings, which that run does not have.
- **Browsers other than Chromium.**
- **Code coverage** is not measured or gated.
