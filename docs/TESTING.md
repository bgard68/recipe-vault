# Testing

[Back to the main README](../README.md)

**6,843 tests** in sixteen suites, and three more suites that are set aside (below). CI runs ten of the sixteen on
every change to code, tests or its own workflow. It runs the four PostgreSQL suites too, unless only the web app's files
changed. A workflow of its own runs the setup scripts' two suites when one of those scripts, or something they use, changes.
Tests are the specification: a failing test means the code is wrong until shown otherwise, and
no test is weakened, skipped or moved out of a blocking check without the owner's approval.

**Set aside by the owner on 2027-01-01, for the move to PostgreSQL.** Nothing is deleted. The Cosmos DB tests stay off
after the move, and [can be switched back on](setup.md#switch-the-cosmos-db-checks-back-on):

- **The Cosmos DB tests**, and with them the tests of their own scripts (`test_trx_only_connection_errors.py`,
  `test_cosmos_batches.py`). CI builds them but runs them only while the repository variable `RUN_COSMOS_TESTS` is `true`.
  So nothing now checks the Cosmos DB store against a database.
- **Older tests that describe the app as it was.** They were set aside until the move was done, and it was done on 1 January 2027. So they are
  to be looked at again now, and the owner decides about each: correct it, take it out, or leave it set aside. Until then they stay as they are.
  Newer tests cover what the app does now:

| Set aside | Why it does not match | Covered now by |
| --- | --- | --- |
| `AuthorizationTests`, the exact list of protected routes | Six routes were added | `Only_the_five_open_routes_can_be_reached_without_signing_in` |
| `JsonContentTypeTests`, every endpoint refuses plain text | It counts 10 routes; there are 13 | `No_endpoint_that_takes_a_body_accepts_plain_text` |
| `PublicationEndpointTests`, the list shows what publishing answered | The limit is 50, not 20 | `What_publishing_answers_is_also_what_the_list_shows` |
| `plainMessages`, the question before a delete | A deleted recipe can be put back for 30 days | `recentlyDeleted`, `undoInApp` |
| `test/set-aside/manageDemo.mjs` (the former `manageDemo.test.mjs`) | Its window and panel are gone, so it cannot load | `manageDemo`, `includeQuestion`, `manageDemoPage` |
| `publicRecipes.spec.ts` | Its window is gone | `ownersDemo.spec.ts` |

- **Two tests, in `RecipeVault.PostgresApiTests` only.** That project runs some of the API tests again on PostgreSQL. These
  two expect the store to be called `local-file`. They still run in `RecipeVault.ApiTests`, where that is right, and
  `StoreNameTests` has the same assertions with `postgres`. The project file holds the filter that leaves them out; a
  `--filter` of your own takes its place, so they can come up then, and fail:
  - `RecipeEndpointTests.Health_reports_status_storage_auth_mode_and_whether_signed_in`
  - `RecipePagingEndpointTests.A_page_holds_at_most_limit_recipes_with_a_token_until_the_last`

## Suites

| Suite | Framework | Tests run | Needs | What it covers |
| --- | --- | --- | --- | --- |
| `server/tests/RecipeVault.UnitTests` | xUnit | 1,409 | nothing | Domain rules, the service layer, sharing, the local file store, keeping what a newer version stored, idempotency, failure mapping, architecture rules, the Cosmos DB indexing policy covering every query |
| `server/tests/RecipeVault.ApiTests` | xUnit, ASP.NET Core test host | 1,250 | nothing | Every endpoint over HTTP: auth, Entra tokens, unreadable tokens, conditional requests, idempotency keys, the meal plan and shopping list, shared links, blocking one of them, choosing what to delete, limits, request bodies, rate limiting, the daily traffic limit, errors, CORS, the start-up store check |
| `server/tests/RecipeVault.PostgresTests` | xUnit | 653 | PostgreSQL 18 (Docker) | The PostgreSQL stores and the app's own backups against a real server |
| `server/tests/RecipeVault.PostgresApiTests` | xUnit, ASP.NET Core test host | 268 | PostgreSQL 18 (Docker) | The whole API over HTTP on a real PostgreSQL |
| `server/tests/RecipeVault.DataCopyTests` | xUnit | 91 | PostgreSQL 18 (Docker) | The tool that copies the data from Cosmos DB to PostgreSQL and back, with a stand-in for Cosmos DB |
| `server/tools/RecipeVault.Restore/Tests` | xUnit | 46 | nothing | The command line of the tool that opens the app's backups, and its clean-up of old copies on your PC |
| `server/tests/RecipeVault.CosmosTests` | xUnit | set aside | Cosmos DB emulator (Docker) | The Cosmos DB store against the real emulator: contract, versions, keeping what a newer version stored, limits, idempotency, sample seeding, the cap's count charge, paging, deleting all of a user's data, the meal plan and shopping list, shared links |
| `test/*.test.mjs` | Node test runner | 2,635 | nothing | Web app: API client, sign-in, staying signed in after a reload, the Back button, retries, timeouts, idempotency keys, import, conflicts, holidays, dragging ingredients, the meal plan, the shopping list, sharing, scaling amounts, hooks, components, accessibility, architecture rules |
| `e2e/*.spec.ts` | Playwright (Chromium) | 67 | nothing (starts its own API and sites) | The real UI against the real API, end to end, the browser's Back button, and dragging with a mouse and a finger |
| `scripts/test_deploy_targets.py` | Python unittest | 13 | Python | Which part of the app a push deploys (`scripts/deploy-targets.py`) |
| `scripts/test_deploy_guard.py` | Python unittest | 16 | Python, git | That a deploy never replaces newer code that already succeeded (`scripts/deploy-guard.py`) |
| `scripts/test_runtime_guard.py` | Python unittest | 14 | Python | That an API build for another .NET version than the web app runs is not deployed (`scripts/runtime-guard.py`) |
| `scripts/test_nuget_vulnerabilities.py` | Python unittest | 10 | Python | That the weekly NuGet audit fails on a known advisory, direct or indirect, and on a report that checked nothing (`scripts/nuget-vulnerabilities.py`) |
| `scripts/test_backup_alert.py` | Python unittest | 13 | Python, bash, curl | When the daily check of the app's backups fails and so sends a mail, and that it shows nothing of a hostile answer (`.github/workflows/backup-alert.yml`) |
| `scripts/test_restore_guide.py` | Python unittest | 4 | Python | That every message which the [restore guide](RESTORE.md#restore-the-postgresql-database-from-the-apps-own-backup) quotes is still in the code |
| `scripts/test_trx_only_connection_errors.py` | Python unittest | 31, set aside | Python | That a Cosmos DB test batch is retried only for an emulator fault (`scripts/trx-only-connection-errors.py`) |
| `scripts/test_cosmos_batches.py` | Python unittest | 8, set aside | Python, bash | That CI's Cosmos DB jobs together run every test class exactly once, and a failed or empty batch fails its job (`scripts/cosmos-tests-in-batches.sh`, `ci.yml`) |
| `scripts/test_provision_azure.ps1` | PowerShell, no test framework | 324 | PowerShell 7.4 or later | The setup scripts `provision-azure.ps1`, `setup-all.ps1` and `setup-neon.ps1` against stand-ins for `az`, `gh`, `git`, Microsoft Graph and the database: finding the publishing owner, what stops before a change, which database is chosen, the settings a deployment keeps, also when they change while the script waits, `-WhatIf` and `-Confirm`, the `production` environment, and that no ID, email address or key is shown |
| `scripts/test_postgres_sql.ps1` | PowerShell, no test framework | 30 | PowerShell on .NET 11 (7.7.1 has it), the .NET 11 SDK, Docker | The SQL side of those scripts (`postgres-sql.ps1`) with the app's own driver on a real PostgreSQL 18: making the table and the role, its rights, changing its password, throwing out whoever is signed in; and the key tool |

Counts are the tests each suite ran and passed locally on 2027-01-01, without the older tests that are set aside. A
test with several inputs counts once per input.

## Run them

| What | Command |
| --- | --- |
| API unit and HTTP tests | `npm run api:test` (same as `dotnet test server/RecipeVault.slnx`) |
| Web tests | `npm test` |
| Lint (zero warnings) | `npm run lint` |
| Type-check | `npm run typecheck` |
| End to end | `npx playwright install chromium` once, then `npm run test:e2e`; one file: `npx playwright test e2e/kitchen.spec.ts` |
| PostgreSQL tests (Docker needed) | `bash scripts/postgres-tests.sh`; [the other projects](#postgresql-tests) with `POSTGRES_TEST_PROJECT` |
| Restore tool tests | `dotnet test server/tools/RecipeVault.Restore/Tests -c Release` |
| Cosmos DB tests | see [setup](setup.md#run-the-cosmos-db-tests) |
| CI script tests | `python3 -I scripts/test_runtime_guard.py`, and the same for each `scripts/test_*.py`; on Windows, `python` |
| Setup script tests | `pwsh -NoProfile -File scripts/test_provision_azure.ps1`, and the same for `scripts/test_postgres_sql.ps1` (Docker needed); neither reaches Azure or Neon |

The PostgreSQL and Cosmos DB tests are not in `server/RecipeVault.slnx`, so the normal run needs neither Docker nor an
emulator. Without their database they **fail** with instructions; they never skip, so a missing one can
never read as a pass.

## What each layer proves

### Unit tests (`RecipeVault.UnitTests`)

| Area | Classes |
| --- | --- |
| Domain rules | `RecipeBuilderTests`, `RecipeLinkTests`, `RecipeTextLimitsTests` |
| Limits | `RecipeLimitTests`, `RecipeBatchLimitTests`; `RecipeStorageLimitTests` (the 20 MB of recipes per user: what is refused and what never is), `RecipeStorageStoreTests` (how each store adds up the sizes; no emulator), `SizeCheckQueueTests` (two checks at once, one per user, and the longest wait) |
| Service | `RecipeServiceTests`, `RecipeServiceConditionalTests`, `RecipeServiceConcurrencyTests`, `RecipeServiceSampleTests`, `RecipeSearchTests` |
| Idempotency | `IdempotencyKeyTests`, `IdempotentRecipeServiceTests`, `LocalFileIdempotencyTests` |
| Meal plan and shopping list | `KitchenBuilderTests` (the rules), `InMemoryUserDocumentStoreContractTests`, `LocalFileUserDocumentStoreTests`, `CosmosUserDocumentTests` (which store the app registers, and the reserved ids; no emulator) |
| Sharing | `RecipeSharingServiceTests`; `RecipeSharingFailureTests` (making, ending, deleting and resetting samples stopped at each store call and repeated, and two requests at once); `TurnOffAllSharingTests` (ending every link: a failure part-way, and links made meanwhile); `InMemoryRecipeShareStoreContractTests`, `LocalFileRecipeShareStoreTests`, `CosmosShareReservedIdTests` (no emulator) |
| Own pictures | `JpegPhotoTests` (what is accepted, what is left out of it, and hostile files); `RecipePhotoServiceTests` (saving while the recipe changes, the limit of 100, and that a picture goes with its recipe, also on a retry); `InMemoryRecipePhotoStoreContractTests`, `LocalFileRecipePhotoStoreTests`, `CosmosRecipePhotoStoreWithoutEmulatorTests` |
| Public recipes | `PublicationServiceTests` (what is refused, what an update keeps, and requests at once), `PublicRecipeCacheTests` (never older than the last change, and a failing store is not asked again and again), `PublicSampleSeedingTests` (new accounts get all of them or none), `PublishedRecipeRemovalTests`; `InMemoryPublicationStoreContractTests`, `LocalFilePublicationStoreTests`, `CosmosPublicationStoreWithoutEmulatorTests` |
| Store contract | `InMemoryRecipeRepositoryContractTests`, `LocalFileRecipeRepositoryContractTests` |
| Local file store | `LocalFileRecipeRepositoryTests`, `LocalFileVersionsAndCountTests` |
| Cosmos DB failure mapping (no emulator) | `CosmosStoreFailuresTests`, `CosmosBatchExceptionTests`, `CosmosClientOptionsFactoryTests` |
| A Cosmos DB that does not answer (no emulator) | `CosmosCallLimitTests` (every store call is given up on after 20 seconds, on a clock the test moves; work made of many answered calls is not cut off; a failed lookup or credential is "unavailable"), `WritesPastTheLimitTests` (a write that was stored although its answer came too late is neither doubled nor lost when it is sent again), `UnknownFieldsPastTheLimitTests` (a save whose first read came too late writes nothing, and the repeat keeps the fields of a newer version) |
| Delete and clean-up | `ThrottledDeleteTests` (when the clean-up after a delete is throttled, the answer does not say that nothing was deleted) |
| Reserved ids | `SamplesMarkerIdTests` (no recipe id reaches the samples marker, also with `#` or `?` after its name) |
| Architecture | `LayerDependencyTests`, `ApplicationPortArchitectureTests`, `EmptyCatchArchitectureTests` |
| Test setup | `CosmosTestTraitTests` (every Cosmos DB test class has the category CI selects by, so none is left out unnoticed) |

### API tests (`RecipeVault.ApiTests`)

The whole API runs in-process over HTTP, with an in-memory store (`LocalFileStoreEndpointTests`,
`LocalFileKitchenTests` and one test of `PhotoEndpointTests` use the real local file store).

| Area | Classes |
| --- | --- |
| Sign-in | `AuthBypassTests`, `AuthorizationTests`, `EntraJwtTests`, `UnreadableTokenTests` |
| Endpoints | `RecipeEndpointTests`, `SampleRecipeEndpointTests`, `LocalFileStoreEndpointTests` |
| Meal plan and shopping list | `KitchenEndpointTests` (saving only over the version read, limits, one user's documents kept from another), `LocalFileKitchenTests` |
| Sharing | `SharingEndpointTests` (the same answer for every link that does not work, only the listed fields shown, the token in no log), `SharingSettingsTests` (the report address, the pause and the two rate limits), `BlockedLinksTests` (a link that was taken down, and mistakes in the list), `StopAllSharingEndpointTests` (only the caller's links end, also while sharing is off) |
| Own pictures | `PhotoEndpointTests` (every refusal, that no request body can set a picture, and that no list or shared link shows one), `PhotoLimitTests` (their own rate limit and daily byte budget) |
| Public recipes | `PublicationEndpointTests` (who may publish, what is refused, and that the public copy goes with its recipe or picture), `PublicRecipeEndpointTests` (what anyone can read, only while it is public, and its limits), `PublicRecipeLimitTests` (the limits as shipped), `PublicRecipesAndListsTests` (an account that has its samples never waits for the public recipes) |
| Deleting data | `DeleteChosenDataTests` (exactly the chosen parts, and nothing without the right confirmation) |
| Contact email | `ContactEmailTests` (signed-in users only, also while sharing is paused, and never an address that is not valid) |
| Concurrency | `ConditionalRequestTests`, `ETagsInListTests` |
| Idempotency | `IdempotencyKeyTests`, `KeyLeftPendingTests` (a saved create or import answers 201 even if its key could not be marked completed) |
| Limits and input | `RecipeLimitEndpointTests`, `StorageLimitEndpointTests` (422 and nothing saved past 20 MB), `SizeCheckQueueEndpointTests` (a size check that waited too long is a 429 and nothing is saved), `BodyLimitTests`, `JsonBodyBufferTests`, `LargeRecipeUpdateTests`, `NonFiniteNumberTests`, `JsonContentTypeTests` (415), `InvalidTextBodyTests` (text that is not valid Unicode) |
| Resilience | `StoreFailureTests`, `StoreUnreachableTests` (a database whose address is not found, or without a credential, is a 503, and the log names only the type of the fault), `StoreAttemptTests` (a store error during a shutdown does not make stopping the API fail), `RateLimitingTests`, `ConcurrentListLimitTests`, `ConcurrentUpdateLimitTests`, `DailyByteBudgetTests` (each budget's refusal and cut, and that saves and health go on), `DailyByteCountTests`, `ResponseByteMeterTests` (what counts, on Kestrel), `ErrorHandlingAndCorsTests`, `StartupStoreCheckTests` (the health headers, and `unavailable` while the check has failed), `StoreOutageWatchTests` (a later outage shows and ends by itself, and health requests never read the store), `HealthHeadTests` (`HEAD` answers like `GET`) |
| Response headers | `SecurityHeadersTests` (`nosniff` on answers, refusals and errors) |

### PostgreSQL tests

`scripts/postgres-tests.sh` starts PostgreSQL 18 in a container of its own, from an image pinned by digest, runs one
test project against it and removes it again. The server listens on this computer only, its data is in memory, and its
password is made for that one run. In Git Bash or Linux:

```bash
bash scripts/postgres-tests.sh
POSTGRES_TEST_PROJECT=RecipeVault.PostgresApiTests bash scripts/postgres-tests.sh
POSTGRES_TEST_PROJECT=RecipeVault.DataCopyTests bash scripts/postgres-tests.sh
```

`POSTGRES_TEST_RUNS=5` runs them five times in a row: a failed run does not stop the next, but the script then ends with an
error. Two at the same time need two names (`POSTGRES_TEST_CONTAINER`). The other settings are at the top of the script.
Logs go to `postgres-test-logs/<UTC time>/`, which git ignores, and are never deleted by it.

| Project | What it checks |
| --- | --- |
| `RecipeVault.PostgresTests` | Every store against the same contract as the other stores; two users, for every method of every store; two connections held at the critical point of each race; text stored byte for byte; expiry; a server that is gone, busy, full or silent; what the app's database role may and may not do; the backups: what goes in comes back out, when one is made, how long it stays, and a changed file that does not open |
| `RecipeVault.PostgresApiTests` | Ten files of `RecipeVault.ApiTests` run again on PostgreSQL, and tests of its own: a user's whole journey, two users, two requests at once, failures and what the log says of them, shared links and public recipes, the database's [daily limits](DATABASE.md#limits-for-neons-free-plan), and that an app nobody uses leaves the database alone |
| `RecipeVault.DataCopyTests` | There and back, stopping and going on, every difference found, and nothing of a document or a connection in the output |

The API tests that stop a fake store at some point cannot run on a real one, and neither can `StorageLimitEndpointTests`, which starts
from one recipe of 20 MB; `JourneyTests` has that limit instead.

The daily limits start again at midnight UTC, so the tests that start the API in process give it a clock of their own, which
starts at six in the morning of a fixed day (`DaytimeClock.cs`). The tests of the daily byte budgets in `RecipeVault.ApiTests` do
the same with `TestApi.WithEntraAt`. So these can run at any time of day (*not tried over a real midnight*).

The test of the unused app watches for 30 seconds. What happens only every few minutes needs
`RECIPEVAULT_IDLE_SECONDS=330` with `POSTGRES_TEST_FILTER=FullyQualifiedName~An_app_that_nobody_uses`; CI does not run
that one.

### Cosmos DB tests (`RecipeVault.CosmosTests`)

CI's log of each batch lists its tests and how many ran.

| Class | What it checks |
| --- | --- |
| `CosmosRecipeRepositoryContractTests` | Recipes, with the same contract as the other stores |
| `CosmosRecipeRepositoryTests` | Round trips, list order, conflicts, imports that save all or nothing, and each user's recipes kept apart |
| `CosmosStoredShapeTests` | Documents another version of the app wrote, with the same contract as the local file |
| `CosmosIdempotencyTests` | A save sent twice |
| `CosmosVersionsAndLimitsTests` | Versions, the recipe cap, and a batch over 2 MB refused before it is sent |
| `SampleSeedingTests` | The sample recipes of a new account |
| `CosmosCountChargeTests` | The cap's count, in RU |
| `CosmosRecipePagesTests` | The paged list and its continuation tokens |
| `CosmosPagingAndErasureContractTests` | Paging and delete-all, with the same contract as the other stores |
| `CosmosUserDocumentTests` | The meal plan and shopping list store, with the same contract as the other stores |
| `CosmosRecipeShareTests` | Share records and lookups, with the same contract as the other stores, and the lookup's expiry |
| `CosmosRecipePhotoTests` | Own pictures, with the same contract as the other stores, saves at the same moment, and that no picture is left without its recipe |
| `CosmosPublicationTests` | Public recipes, with the same contract as the other stores, the two documents as stored, and that an account that has its samples does not load them |
| `CosmosStorageLimitTests` | Whose recipes count towards the size limit, and that only a large save pays for adding up |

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
| `staySignedIn` | The real app over the installed MSAL, with Microsoft's answers scripted: a reload stays signed in without a pop-up, and only as the person who was signed in; sign-out, expiry, a refused or damaged stored sign-in and the demo leave nothing stored; a duplicate of the tab is signed out too, also while it waits; when the API or Microsoft does not answer, the page says that the user is still signed in and offers only "Try again" and "Sign out"; blocked storage still works |
| `authEntra` | With a fake MSAL client: where tokens are kept, the API gets the access token and never the ID token, renewal falls back to a pop-up, and a renewal that returns another account, or ends after sign-out, is refused and nothing is sent |
| `useSession` | Replies meant for an earlier session can be told apart, a failed Microsoft sign-out is shown, and the sign-in screen does not wait for the API |
| `signInAgain`, `signInAgainMsal` | "Start again" after a closed sign-in window: only the latest sign-in signs anybody in, and the second file checks that against the installed MSAL; the account window shows a renewed sign-in |
| `strongPassword`, `passwordMaker` | The password that the sign-in card makes: every character as likely as any other and all four kinds in it; it is nowhere in the page while hidden, never logged, what is copied is what is shown, and a refused copy leaves it selected |
| `renewSignIn` | The real app over the installed MSAL: the way out while a request waits for the window that renews the sign-in. Going back keeps what was typed and sends nothing, opening the window again saves once, and a late answer saves nothing and signs nobody in. A window the browser blocks waits for a click, and does not come back by itself after going back |
| `expiryWhileEditing` | The real app: a 401 on the meal plan or shopping list does not close the open recipe form, and the session ends when the form closes unless a save worked |
| `accessibility` | Errors are announced, and form errors are scrolled into view; the fields it checks have names; the filters and rating stars say which one is on |
| `importPlan` | How a backup is split (100 recipes, 1 MiB), and what the user is told at the end |
| `importInChunks` | The import against a scripted server with the real limits: a big backup arrives whole, a second try with the same file saves nothing twice, a refused entry's message says which recipes to take out, a 413 halves the chunk, and sign-out stops it and frees the next session |
| `importEnds` | What the user is told about a file with nothing to import, and delete-all waiting, for the same user only, for a chunk sent before the session ended |
| `sessionOwnership`, `sessionChangeInHooks` | A request belongs to the session it started in: it is never sent or resent with the next user's token, and its errors are not shown to them |
| `sessionExpiry`, `sessionExpiryBusy` | When a session ends, nothing the last user left open can be seen or saved by the next one, no action stays busy for them, and search and filters are reset; a late renewal or save is refused, signing in again works at once, and a token renewal closes nothing |
| `duplicateKeys` | A duplicate or a new recipe keeps its key until it is saved, delete-all forgets the keys, and which recipes have a quick update running |
| `useDuplicateRecipe`, `duplicateSessions`, `recipeCopy` | Duplicate leaves the original open, its message says which recipe is open, each copy gets its own title within the API's limit, and a retry finishes the same copy, for the same user only |
| `listLoadGuards` | Delete-all sends nothing while the list loads and cancels a running load when it succeeds; an import waits out a 60-second `Retry-After`; a long message stays on screen longer, and an older message's timer never removes it |
| `appListLoading` | The real app: what is disabled while the list loads or after a failed load, "Try again" waiting for an import, and Edit waiting for a favorite change |
| `importRepeats`, `importRepeatsApp` | Recipes the list already has: which count as the same, and that nothing is sent before the user has chosen; an import that stopped half-way goes on without asking again; and the same question in the real app |
| `refreshButton`, `refreshBesideOthers` | The Refresh button in the real app: it brings in what another device added, changed and deleted, undoes nothing this tab did meanwhile, keeps an open form, and takes off a recipe that a long read missed only after a 404. The second file runs it beside a load, an import, a restore, delete-all and the end of the session |
| `anySignal` | Requests, their time limit and stopping them in a browser without `AbortSignal.any` |
| `recipesLocalStorage` | In the demo and the local preview, full or blocked browser storage gives a message that says what to do |
| `refreshRecipes` | The quiet second read of the list only adds what is new, undoes no save or delete made meanwhile, and does not end the session when it fails |

The demo, pasting a recipe, and the legal pages:

| File | What it checks |
| --- | --- |
| `demoMode` | The demo sends nothing to the API or Microsoft but a plain read of the public recipes, with no query, body or sign-in; an account MSAL already holds at start-up (scripted with a fake client) wins over its link, and demo and account recipes never mix |
| `demoLocalPreview` | Without Entra settings the demo link changes nothing |
| `publicRecipesApi` | Reading the owner's public recipes: nothing of the visitor's is sent, a hostile answer gives plain, limited recipes or none, and an answer that is no list never passes for an empty one |
| `publicRecipesShown` | The public recipes on screen: when the list is asked for, whose photo a copy shows, and who sees the owner's screens |
| `publicCopies` | The demo's copies of the public recipes follow updates and removal until the visitor changes them, and nothing the visitor did is undone, in this tab or another |
| `publicDemoApi` | What the public list says beside its recipes (which of the app's they replace, which are off, whose photo they have), from an answer that is not trusted, and the owner's calls for links and places |
| `replacedSamples` | The app's recipes that the owner replaced or turned off, in a visitor's list: nothing that the visitor changed or deleted is undone |
| `manageDemo` | The Manage demo page and its question about notes and photo in the real app: only the owner sees them, no notes or photo go out that the owner has not ticked and seen, and nothing is said to have worked before the API said so |
| `demoList`, `manageDemoPage` | The list: what each row and the notice say in every state, what the controls do, lists that contradict each other, what goes while the owner searches, and the focus after a copy |
| `demoActions` | What the switches, questions and buttons send, also when another device has changed something meanwhile; nothing that failed or is not known is said to have worked |
| `includeQuestion` | The question about notes and photo: nothing is ticked that the demo does not show already, and nothing goes out that was not ticked while it was on screen |
| `saveAndUpdateDemo` | Save and Update Demo in the real app: Enter never changes the demo, nothing goes there that was not saved, and an action waits for the links that the app saves by itself, but not for ever |
| `builtInLinks`, `sameNames` | When a copy still counts as the app's recipe and which may be linked; the question about recipes of the same name, whose answers send nothing out |
| `manageDemoAdd` | Copying the built-in recipes and their photos into the owner's own: pressing again adds only what is missing, whatever went wrong before |
| `newSamples` | A list kept in the browser from before a sample was added gets it once, on the next visit; edits, deletions and an emptied list stay, and a full storage changes nothing |
| `recipesLocalTabs` | Recipes kept in the browser, open in two tabs: a change keeps the other tab's changes to other fields, and does not bring back a recipe deleted there |
| `parsePastedRecipe` | Reading JSON-LD, page source and plain text; each limit is the API's own, and going over one gives a warning |
| `parsePastedRecipeHostile` | Hostile pastes: markup, invisible characters, bad links, deep nesting and huge input give plain text within the limits, or a refusal, and stay fast |
| `parsePastedRecipeValues` | Ingredient lines, times and servings as sites write them give the right value or none, stay right when doubled, and no step is lost because it looks like a label |
| `pasteRecipe` | The form: nothing is saved before Create Recipe, typed values are replaced only after a yes, a failure keeps the text, and the paste is not logged |
| `ingredientOrder` | Moving an ingredient up or down: the row keeps its values, id and focus, the new position is announced, and the order shown is the order saved |
| `demoRecipes` | The recipes that only the demo has: every demo list gets them once, restoring brings them back, an account and the local preview never have them, and a photo is optional, but one that is there is in the project and belongs to one recipe |
| `demoWording` | The delete-all and restore-samples dialogs speak of the demo in the demo, and keep their wording for a signed-in user |
| `legalPages` | `privacy.html` and `terms.html` have no scripts or inline styles, load only their own stylesheet and the tab icon, hold no email address and are part of the build |
| `legalPagesIcon` | Both pages have the app's tab icon |
| `plainMessages` | A lost connection, the API's technical answers, a failed Microsoft window and a photo that was not saved are told in plain words, with the names the buttons and fields really have |
| `parsePastedRecipeEmail` | A recipe pasted from an email: greetings and sign-offs are not taken for the title or a step |
| `parsePastedRecipeSurroundings` | More greetings, sign-offs and a recipe card's unit and scale buttons are left out, and titles, steps and ingredients that resemble them stay |
| `parsePastedRecipeUnheaded` | A recipe without headings, as a social media post has it: ingredients and steps are found, a guess gives a warning, the page's own lines and hashtags are left out, no line of the recipe is lost, and hostile input stays fast |
| `pasteRecipeDefaults` | The form names a category and difficulty that the pasted recipe did not give, but not ones the user has set |
| `quickPasteIngredients` | The form's quick paste list: an amount is read whole or left in the item as written, and a bullet or check box in front is taken off |
| `recipeFormTags` | With more than 12 tags the form says how many to remove, and saves nothing until then |
| `recipeFormUnsaved` | Text still in a paste box: Save includes the quick paste lines, and closing the form or leaving the page asks first |
| `typedWhileSaving` | The real app: what is typed, tagged or pasted while a recipe is saving stays in the form and goes to the same recipe with the next save, the demo waits for it, and without anything newer the form closes |
| `recipeFormFocus` | Focus after removing a row, after Add to ingredients and on a refused link, and a held Enter key does not go on to the next button |

The meal plan, the shopping list, sharing and deleting data:

| File | What it checks |
| --- | --- |
| `kitchenApi` | Reading and saving with a version, which saves may outlive the page, an unusable answer is an error and not an empty document, and browser-only storage |
| `userDocument` | Syncing: one save at a time, conflicts, lost answers, a full list or plan after a conflict, retries, a 401 with something unsaved, leaving the page, sign-out, and a delete while something is being saved |
| `mealPlan`, `mealPlanView` | Days and weeks in any time zone and across clock changes, and making room in a full plan; planning, changing and removing a recipe, focus and messages |
| `missingRecipes` | The real app: a planned recipe that is not on the list is looked for once before the plan says that it was deleted |
| `shoppingList`, `shoppingAmounts`, `shoppingOrder`, `shoppingListView`, `shoppingListMoves`, `shoppingListDrag` | Which items are added up and how a total is written, an amount that is not certain is not added up, applying a change twice; the view's rows, focus, copying and printing, checking off in place, moving up and down, dragging, and an edit form that stays when its item is checked off, joined to another or deleted elsewhere |
| `dialogEscape` | One Escape closes only the window on top, for every pair of the windows that share that rule, also when the one on top is busy |
| `importBehindOpenRecipe` | A recipe left open during an import shows what was imported, so editing it does not undo another device's change |
| `pageErrorBoundary` | A page that breaks gives a message and a Reload button, not a blank page |
| `sendText` | The plain text of a list, a recipe and a week, without the chef's notes; a shared link, only after it was made; the device's share menu, a stand-in here, being closed, refused or missing |
| `scaleIngredient`, `scaleRange`, `ingredientChecklist` | Amounts, ranges and second measures at other servings, and that an amount that cannot be scaled safely is left as written and said so |
| `cookingAmounts` | Scaled amounts are shown in measures a cook has, never as zero, and say so when they are not exact; the shopping list still adds up the exact ones |
| `kitchenWiring` | The real app: adding and planning from a recipe's window, messages, dialogs, and signing out with something unsaved |
| `appViews` | Switching between Recipes, Meal plan and Shopping list: focus, and each document loaded only when needed |
| `copyOverView` | A copy made over the meal plan or the shopping list leaves that view on screen; a new recipe goes to the recipes |
| `shareRecipe` | The Share dialog: a link is shown once, and after a lost answer it does not claim that sharing is on or off without knowing |
| `stopAllSharing` | Stop All Sharing asks first and does not say "stopped" after a failure; a refusal after an earlier try does not count as "nothing changed", here or in the Share dialog |
| `accountContact` | The contact email in the account window: asked for only after a click, a hostile address refused, nothing about the user in the email links, and a true message without an address or after a failure |
| `sharedRecipePage` | The page a link opens: the token only in the request body, nothing stored, no sign-in code loaded, hostile values shown as text, the photo only after a click, and the report email |
| `deleteChoices`, `earlierWrites` | Exactly the chosen parts are deleted, and a recipe write from an earlier session of the same user is waited for |
| `deleteAllDataTimeout` | "Delete my data" without an answer in time is sent again, and the second count is not reported as the whole |
| `deletedRecipesApi` | Undo and Recently deleted over HTTP: what is sent, what is sent again after a lost answer, and what is made of an answer that is not as agreed |
| `recentlyDeleted`, `emptyReadsAgain` | The Recently deleted window: its states and focus, and nothing is deleted or put back by accident or twice; Delete all forever reads the list again, and asks again about a recipe that was not on screen |
| `actionBar`, `undoInApp`, `useRecipeMutationsUndo` | The bar with Undo: how long it stays and what holds it, and in the real app, with an account and in the demo |
| `deletedLocal`, `undoForgotten` | Undo in the demo: the recipe comes back with its picture, ID and place, a full storage never loses it, and it is gone from memory once the demo is left |
| `deleteNote` | What the question before a delete says of the demo, and nothing while that is not known |

Recipe cards, the recipe window and other small parts:

| File | What it checks |
| --- | --- |
| `appHeader` | The header's buttons and its More menu on phones, with keyboard and focus, and the words for where recipes are saved |
| `recipeCollectionControls` | Where focus goes in the toolbar, the list and the delete question, the counts only once they are known, what an empty collection says, and declared sizes (stars, card text, the room for a toast) |
| `colorContrast` | Computed from the stylesheets, in both themes and in print: 4.5:1 for text, 3:1 for icons, control outlines and the focus ring |
| `recipeDetailHeader` | The buttons of the recipe window and its More menu on phones, with keyboard and focus |
| `recipeWindowStates` | The recipe window says whether a recipe is a favorite and a step is ticked, and announces new servings |
| `cookingMemory`, `cookingInApp` | Ticks and chosen servings are there when the recipe is opened again, follow their row after an edit, are written to no storage, and are gone after sign-out |
| `screenWakeLock` | Against a fake of the browser's API: the screen is kept on only while a recipe is open and the page is in use, and a refusal is quiet |
| `backdropClose` | Only a press and a click beside a window close it, not a text selection dragged out of it; the account window and the recipe form included |
| `savedRecipeVisible` | A new recipe that the search or filters would hide is shown, and the message says how |
| `movedRowHighlight` | The ingredient row moved last is marked |
| `ingredientDrag` | Dragging an ingredient by its grip: the order changes only on the drop and is saved; Escape, a cancelled pointer, a second finger, a removed row and a closed form leave the list as it was and nothing running; a tap shows the row's arrows |
| `holidays` | Which tags stand for a holiday, however they are typed, and the order the holidays come in |
| `holidayTags` | Holidays in the recipe form's tag bar: typing finds each by its name, it is saved as its tag and taken out in every spelling, and the 12-tag limit and the question about unsaved changes still work |
| `recipeTagBox` | The recipe form's tag bar: what typing offers, adding and removing tags by mouse and keyboard, and typed text that was not added is still saved |
| `tapTag` | A tag pressed in an open recipe closes it and shows only the recipes with that tag, from any view, and where focus goes; cards show no tags; the form's tag bar offers the user's own tags |
| `searchBar` | The search box that holds the filters too: what typing finds and offers, adding and removing filters by mouse, touch and keyboard, when the choices open and close, and where focus goes |
| `smartSearch` | Tags and quick filters to choose from, the number of recipes found and when it is announced, accents, one mistyped letter, and the arrow keys |
| `holidayFilter` | The Holiday filter offers only the holidays in use, and can always be undone |
| `recipeTypePhotos` | A recipe without a photo gets the photo of its type, and every type has one in the project |
| `shippedPhotos` | Every photo in the project is a whole JPEG or WebP with only a picture's own parts: no comment, no place it was taken, nothing after its end. Made-up bad files show that the check finds each of these; it does not see bytes hidden in the compressed pixels or their tables |
| `samplePhotos` | Every sample recipe of an account shows a photo of its own from the project, never from another site; the user's own photo wins, and a renamed sample shows none |
| `photoFallback` | A photo that does not load looks like no photo, and a changed link is tried again |
| `shrinkPhoto`, `shrinkPhotoPixels`, `recipePhotoField`, `photoSave`, `photosApi`, `photosDemo`, `ownPhotoShown` | The user's own picture: which files are refused, one with too many pixels before it is decoded, and how one is made small; choosing, pasting and dropping it in the form; that it is saved after its recipe and what happens when only it fails; what is kept on the device, for whom, and that it goes when the picture, its recipe or the session does; and showing it |
| `backupPhotos`, `backupPhotosDialogs` | Pictures in a backup file: out and in again unchanged, each with its own recipe, hostile ones refused without costing a recipe, and trying again only what is missing |
| `importMessageTooLarge` | The import message names the recipes that were too large and stays short |
| `favicon` | The tab icon is served, holds nothing active and is allowed by the content policy |
| `ownFonts` | The fonts come with the site and their licences, and no page, stylesheet or content policy names another site for them |

### End to end (`e2e/`)

Playwright drives Chromium against the real API (local file store, in a temp folder) and the
real Vite site. Tests run one at a time, each from the same starting data, and a failed test is not
tried again.

`recipes.spec.ts`: samples shown, with their photos; create, edit and delete, each surviving a
reload; clearing the photo and source links; favourite and rating saved; search by title and by
tag; importing a JSON file; restoring a deleted sample; and a save from a stale page not
overwriting a newer edit.

`typedWhileSaving.spec.ts`: text typed while a slow save runs stays in the form, and the next save puts it in the same
recipe: a new one, at computer and at phone size, and an edit, without a conflict.

`kitchen.spec.ts`:

- a recipe planned from its window, changed and removed, each surviving a reload;
- ingredients added for the chosen servings, the same thing from two recipes shown as one row, ticked
  off and cleared;
- a planned week added to the shopping list, without the next week;
- the demo: planner and list kept over a reload, no sharing, no API call but the read of public recipes.

`shoppingListLines.spec.ts`: an item is crossed out in its place, moved and deleted, at computer and at phone size.

`shoppingListDrag.spec.ts`: an item dragged with the mouse and kept over a reload; the page scrolling while an item is
held at its top or bottom edge; on a phone, a finger beside the grip only scrolls, a tap on the grip shows the arrows,
and the first tap after an edit saved with Enter counts.

`sendText.spec.ts`: a recipe and the shopping list sent from a 320 px phone, straight from the press, and the week's
button on the screen. A stand-in takes the place of the device's own share menu, which a test cannot drive.

`sharing.spec.ts`:

- a shared link opened by someone who is not signed in: nothing private on the page or in the API's
  answers, the photo only after a click, the report email, and the link dead after it is turned off or
  replaced, or its recipe is deleted;
- the link's token in no request address or referrer, and no Microsoft host contacted by the shared page.

`ownersDemo.spec.ts`: the site's owner puts a recipe in the demo without its photo and notes, a visitor sees it
there without them, and it leaves the demo when the owner takes it out. And with both: the visitor marks it as a
favorite, the owner changes the title and updates the demo, and the visitor gets the new title and keeps the mark.

`recentlyDeleted.spec.ts`: a deleted recipe put back with Undo, which the meal plan then opens again, and from Recently
deleted with its photo, while its old link stays dead; a failed Undo; and one deleted forever that cannot be put back.

`deleteData.spec.ts`: deleting only the shopping list, only the recipes, and everything.

`narrowScreen.spec.ts`: in the meal plan's narrowest week, a long recipe name is not cut; on a 320-pixel-wide screen, nothing scrolls sideways, also with the
header's More menu open, and the delete question is
neither cut off by its window nor squeezed by its buttons.

`searchBar.spec.ts`: the filters open over the recipes and under the header, work by keyboard alone, and offer fewer tags on a phone.

`ingredientDrag.spec.ts`: an ingredient dragged with the mouse and saved; at phone size, with real touch
input, a drag that scrolls a long form, a finger beside the grip that only scrolls, and a tap that shows
the arrows.

`photosApi.spec.ts`: a picture of 4000 x 3000 is stored by the API within its limits, comes back from it to a
device that has no copy, is replaced and removed, and comes back with a backup after its recipe was deleted.
`photos.spec.ts` and `photoBackup.spec.ts` do the same in the demo, with a picture turned by a phone, one pasted
from the clipboard, and files that are no picture, broken or hostile.

`passwordMaker.spec.ts`: the password from the sign-in card is copied, pasted with the keyboard on another page,
and is still the same one on the card; the site neither keeps nor sends it.

`playwright.config.ts` starts the API with a made-up report address, because sharing is off without
one, and `e2e/start-api.mjs` raises the shared-link rate limits and makes the local dev user the one who may
publish recipes. In every file but `recipes.spec.ts`,
`photosApi.spec.ts`, `searchBar.spec.ts`, `ingredientDrag.spec.ts` and `typedWhileSaving.spec.ts` the browser's clock is set to a fixed day, and photos are answered by the
test (`e2e/kitchenFixtures.ts`). The demo and Microsoft checks need a site with sign-in configured, so they
start a second Vite server on port 5184 with a made-up tenant; nobody signs in to it.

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

While the Cosmos DB tests are set aside, every Cosmos DB job is skipped, the "Protect main" ruleset does not require
`API Cosmos DB tests (emulator, blocking)`, and Deploy API waits for the other jobs only. The API job still builds those
tests. The table and text below describe CI after you
[switch the Cosmos DB checks back on](setup.md#switch-the-cosmos-db-checks-back-on).

| Job | Runs | Blocks |
| --- | --- | --- |
| Frontend | lint, web tests, type-check, build, and a check that the production bundle has no test path | Yes |
| API | build (warnings are errors), the unit and API tests, and the tests of the NuGet audit's rule (`scripts/test_nuget_vulnerabilities.py`), the backup alert (`scripts/test_backup_alert.py`) and the restore guide's quotes (`scripts/test_restore_guide.py`) | Yes |
| Browser E2E | Playwright | Yes; gates both deploys |
| `API PostgreSQL tests` | the three PostgreSQL projects, each on a server of its own, and the restore tool's tests. Skipped when a change touches only the web app's files, its tests or docs | Yes; gates Deploy API |
| Cosmos DB, blocking | every emulator test but the two below, in five batches, each a job of its own with a fresh emulator, side by side; a batch that failed only from an emulator fault (a dropped connection, a thrown 408 timeout, or a crash Docker reports) runs once more. Each job first runs the 31 tests of that retry rule and the tests of the batch split (`scripts/test_cosmos_batches.py`). One required check, `API Cosmos DB tests (emulator, blocking)`, combines the five results | Yes; gates Deploy API |
| Cosmos DB, large batch | the 2 `EmulatorLargeBatch` tests | No: reports only |
| Decide what to deploy | the tests of the deploy rule (`scripts/test_deploy_targets.py`), of the stale-deploy guard (`scripts/test_deploy_guard.py`) and of the .NET version guard (`scripts/test_runtime_guard.py`), then, on `main`, which part to deploy, and whether the PostgreSQL tests are needed | Yes |

CI is also the deploy pipeline: its Deploy API job runs only after Frontend, API, Browser E2E, PostgreSQL and
Cosmos DB (blocking) pass for the same commit, and its Deploy web job after Frontend, API and
Browser E2E, and after Deploy API succeeds if the API changed too. The PostgreSQL and Cosmos DB jobs keep
their logs as artifacts for 90 days; the PostgreSQL job first checks that they hold no password. The PostgreSQL job has
run on GitHub since 2027-01-01, and the "Protect main" ruleset [requires it](setup.md#6-harden-a-public-repository). Why the emulator tests run in batches and why two
of them do not block is in [setup](setup.md#why-the-emulator-tests-are-run-this-way) and
[LESSONS-LEARNED.md](LESSONS-LEARNED.md#ci-and-testing).

`postgres-soak.yml` (started by hand) runs the PostgreSQL job's tests 20 times at once. All 20 had to pass before the
live app moved to PostgreSQL, and did. That was this project's own rule for that one move: for an ordinary change, the
PostgreSQL job in CI is enough.

`cosmos-soak.yml` (started by hand) runs the Cosmos DB tests 20 times at once to measure how
often the emulator fails. It is disabled on GitHub while those tests are set aside.

`actionlint.yml` runs only when a workflow file changes: actionlint 1.7.12 (pinned by digest),
with the shellcheck and pyflakes in its image checking every `run:` step. Any finding fails it.

`setup-scripts.yml` runs only when a `scripts/*.ps1` file, something those scripts use (`infra/main.bicep` and its
parameters, the SQL files, the key tool; [the whole list](setup.md#the-workflows)) or the workflow itself changes. One job runs `scripts/test_provision_azure.ps1`, the
other `scripts/test_postgres_sql.ps1`, which needs a PowerShell on .NET 11. Both failed on GitHub, on Linux, in the run of pull request 24: the
first run of the PostgreSQL test, and the first of the other with its newest cases. Both then passed in a Linux container
([lesson 112](LESSONS-LEARNED.md#112-the-newest-set-up-tests-had-run-on-windows-only)). Neither is a required check.

`nuget-audit.yml` runs weekly or by hand and blocks nothing: it fails when a NuGet package of any
.NET project, the tools and the PostgreSQL and Cosmos DB tests included, has a known security advisory.

## What is not covered, and why

- **Neon.** Tests run against the official PostgreSQL image, not against Neon's service: how it wakes, what it answers
  at its own limits, and its set-up user without superuser rights are not tested there. Before the move, a trial by hand ran the app and the
  restore tool once on Neon itself, set-up user and waking included; its limits were never reached. The copy tool's
  tests use a stand-in for Cosmos DB; it met the real one in the move on 1 January 2027.
- **The setup scripts against real Azure, GitHub and Neon.** Stand-ins take their place, so a test does not show what a deployment really does.
- **The live Cosmos DB service.** Tests run against Microsoft's emulator, which has failures the
  service does not. The two large-batch tests are checked against the emulator in a non-blocking
  job, and the same rules are checked without it.
- **Real Entra sign-in.** API tests sign their own tokens with a test key and check every
  validation rule; the web tests use a fake MSAL client, or in `signInAgainMsal`,
  `staySignedIn` and `renewSignIn` the installed MSAL with Microsoft's answers scripted; the end-to-end tests use the local
  sign-in bypass. Signing in through Microsoft is checked by hand after setup.
- **Pasting a recipe, and most of the demo, in a real browser.** The web tests cover both. The Playwright
  tests do not paste, and use the demo only for the meal plan, the shopping list, deleting the list, pictures
  and public recipes.
- **Leaving the page with an unsaved change in a real browser.** The web tests check when the app asks
  the browser to keep the user on the page and which saves are sent with `keepalive`, not what a browser
  then does.
- **Keeping a phone's screen on.** The web tests use a fake of the browser's API.
- **Browsers other than Chromium.**
- **Code coverage** is not measured or gated.
