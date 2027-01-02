# Lessons learned

[Back to the main README](../README.md)

What went wrong while building RecipeVault (December 2026 and January 2027), how each problem was found, what
caused it, how it was fixed, and what stops it coming back. Every entry names the commit that
fixed it and the code, test or gate that now guards it, so each claim can be checked. Entries 109 to 112 were
fixed in the commits that added them here. Where an entry
says "the 22 December sweep", that is the commit that added entries 35 to 51 to this page.

Where the history does not record how a problem was found, the entry says so rather than
guessing.

Looking for something else? [Why the app left Cosmos DB, and how the move went](#from-cosmos-db-to-postgresql) ·
[Which agents did what in the move](#who-did-what-the-move-to-postgresql),
[after it](#who-did-what-after-the-move) and [before it](#who-did-what-tags-pasted-recipes-and-pictures) ·
[How the agents work, attack the app, and what they found in public recipes and Recently deleted](HOW-THE-AGENTS-WORK.md) · [What caught what](#what-caught-what) ·
[The rules we follow now](#rules-we-follow-now)

## Top gotchas

| Symptom | Entry |
| --- | --- |
| Anyone could act as any user by sending one header | [1](#1-a-forged-identity-header-was-trusted) |
| The website's ID token opened the API | [3](#3-an-id-token-was-accepted-as-an-api-token) |
| A request could write fake lines into the log | [4](#4-log-forging-through-the-request-path) |
| Errors vanished without a trace | [5](#5-swallowed-exceptions) |
| Sign-in gave up while the API was still waking | [6](#6-sign-in-gave-up-on-a-sleeping-api) |
| Busy database answered 500 instead of "try again" | [8](#8-database-throttling-came-back-as-500) |
| Two tabs overwrote each other's edits | [10](#10-lost-updates-between-two-tabs) |
| A retried save created the recipe twice | [11](#11-duplicate-recipes-from-a-retried-save) |
| Photo or source link could not be cleared | [13](#13-photo-and-source-links-could-not-be-cleared) |
| Cosmos DB tests failed in CI but the app was fine | [16](#16-the-cosmos-db-emulator-crashed-under-one-long-run) to [19](#19-two-large-batch-tests-still-failed-in-ci) |
| A CI step ran zero tests | [20](#20-a-log-file-name-made-the-test-run-skip-every-test) |
| Deploy failed with `AADSTS700213` | [27](#27-the-deploy-identity-never-matched-githubs-token) |
| CI ran for a change to a README | [30](#30-ci-ran-for-documentation-changes) |
| One user's request could run in the next user's account | [34](#34-one-users-request-could-run-as-the-next-user) |
| A sign-in window the user had given up could still sign somebody in | [35](#35-msals-override-does-not-cancel-every-earlier-sign-in) |
| Text in the recipe form was lost on Save, reload or an expired sign-in | [36](#36-text-in-the-recipe-form-could-be-lost) |
| The database was down and the health check said "ok" | [45](#45-a-database-outage-after-start-up-did-not-show) |
| A test passed while the thing it checks was broken | [49](#49-tests-that-passed-with-the-fault-still-there) |
| "Nothing has changed" was shown when something had | [51](#51-a-message-said-nothing-had-changed-without-knowing-it) |
| One person could stop the free app for the rest of the day | [52](#52-one-person-could-use-up-the-days-outgoing-traffic) |
| A rollback or an old tab could erase newer data | [53](#53-older-code-erased-or-refused-what-a-newer-version-stored) |
| The recipe form stayed locked after a sign-in window was closed | [57](#57-the-form-stayed-locked-while-the-sign-in-was-renewed) |
| Random browser tests timed out while the app was fine | [74](#74-the-app-waited-for-googles-fonts) |
| Importing a backup doubled the recipes | [58](#58-importing-a-backup-made-copies-without-asking) |
| A database fault left the user waiting instead of "try again" | [60](#60-a-database-fault-took-longer-than-the-app-waits) |
| A 500 instead of a 401 for a sign-in token that cannot be read | [92](#92-an-unreadable-sign-in-token-was-logged-as-a-server-fault) |
| A free database that should sleep stays awake | [96](#96-the-health-check-would-have-kept-the-database-awake) |
| The database's monthly traffic runs out faster than the use explains | [97](#97-a-refused-change-read-the-whole-recipe) |
| "Exception while writing to stream" after something was stopped | [102](#102-a-restore-that-was-stopped-said-the-connection-was-lost) |
| Every request is slow while one waits for a silent database | [103](#103-a-silent-database-held-up-every-other-request) |
| "address already in use" in API tests that asked for a free port | [104](#104-two-api-tests-tripped-over-their-own-set-up) |
| Text typed while a recipe was saving was gone | [111](#111-what-was-typed-while-a-recipe-was-saving-was-lost) |
| Tests pass on Windows or in the afternoon, and fail on Linux or at night | [106](#106-the-backup-tests-failed-before-1100-utc), [109](#109-five-tests-of-the-daily-limits-can-fail-over-midnight-utc), [112](#112-the-newest-set-up-tests-had-run-on-windows-only) |

## Security

### 1. A forged identity header was trusted

- **Symptom:** any caller could send a base64 `x-ms-client-principal` header and read, create
  or delete another user's recipes.
- **Found by:** not recorded in the commit.
- **Root cause:** the original standalone Function App treated that header as proof of sign-in.
  Outside Azure Static Web Apps' managed API, nothing strips it, so the caller controls it.
- **Fix:** identity comes only from a signature-checked Entra token (`4086d11`). The .NET API
  never reads the header.
- **Prevention:** `AuthBypassTests` sends a forged header and expects 401.

### 2. The local sign-in bypass could switch on in a hosted deployment

- **Symptom:** on any host without `WEBSITE_SITE_NAME`, one setting signed every caller in as
  the local dev user.
- **Found by:** not recorded in the commit.
- **Root cause:** a single condition guarded the bypass.
- **Fix:** it needs three independent conditions: the `Development` environment,
  `LocalDevAuth:Enabled`, and no Azure host (`d324640`, `99686c5`;
  `server/src/RecipeVault.WebApi/Auth/LocalDevAuthGate.cs`). A fallback authorization policy
  refuses any endpoint that forgets to require sign-in (`4bcef3e`).
- **Prevention:** `AuthBypassTests` checks each condition on its own.

### 3. An ID token was accepted as an API token

- **Symptom:** the website's ID token, meant only for the browser, was accepted by the API.
- **Found by:** not recorded in the commit.
- **Root cause:** the audience check alone lets an ID token through, because both carry the same
  client ID.
- **Fix:** the API also requires the `recipes.access` scope (`07c3dfc`).
- **Prevention:** a test sends a token without the scope and expects it refused.

### 4. Log forging through the request path

- **Symptom:** an encoded CR/LF in a request path could start a fake line in the server log.
- **Found by:** CodeQL, on the central error handler.
- **Root cause:** the handler logged the request's method and path exactly as sent.
- **Fix:** `LogSafe.Text` replaces control, format and line-separator characters before
  logging (`ee8bec3`).
- **Prevention:** a test sends CR/LF and U+2028 and fails against the old handler; CodeQL runs
  on every code change.

### 5. Swallowed exceptions

- **Symptom:** an Entra metadata outage looked like a silent sign-out; the local file store
  could overwrite data it failed to read; failed favourite, rate and delete calls vanished.
- **Found by:** not recorded in the commit.
- **Root cause:** empty or catch-all `catch` blocks with no stated reason.
- **Fix:** every swallowing catch either got a written reason or stopped swallowing
  (`1c0d66b`, `befbba8`).
- **Prevention:** ESLint `no-empty` with `allowEmptyCatch: false` and `no-floating-promises`
  (`eslint.config.js`), because CodeQL has no empty-block query for JavaScript; an architecture
  test for the server (`EmptyCatchArchitectureTests`); CodeQL.

## Reliability

### 6. Sign-in gave up on a sleeping API

- **Symptom:** after a quiet spell, sign-in failed with an error.
- **Found by:** not recorded in the commit.
- **Root cause:** App Service F1 unloads an idle app, and waking it takes a minute or more; the
  web app gave up after about 30 seconds.
- **Fix:** the web app keeps checking for up to 90 seconds and tells the user the service is
  waking up (`d4803d3`; `src/api/apiWakeup.ts`). Later, the sign-in screen stopped waiting for the
  API: it shows at once, a background health check starts waking the API, and any long wait comes
  after the Microsoft pop-up (`src/api/authApi.ts`).
- **Prevention:** the `apiWakeup`, `useSession` and `authEntra` tests. Since 22 December 2026 an
  uptime monitor asks for `/api/health` every 5 minutes, well inside F1's idle unload of about 20
  minutes, so the app stays awake (see [setup](setup.md#8-set-up-the-uptime-monitor)).
- **What did not work:** `keep-warm.yml`, scheduled every 15 minutes, was meant to do that, but
  GitHub's best-effort schedule has run it hours apart. It stays on as the backup outage alert.

### 7. Hosting moved from Functions to App Service F1

- **What happened:** the API started as an Azure Function App, moved to Flex Consumption
  (`e321a0b`), then to an ASP.NET Core API on App Service F1 (`9292473`, `99686c5`). The
  storage account and its roles went with Functions, because only the Functions host needed
  them.
- **What it taught:** F1's scarce resource is CPU time, so the package ships only what Linux
  runs and uses the workstation garbage collector (`84a9621`), and requests are rate-limited
  per client address (`19adf67`).

### 8. Database throttling came back as 500

- **Symptom:** when Cosmos DB was busy, the user saw a server error instead of a retry.
- **Found by:** not recorded in the commit.
- **Root cause:** throttling (429) and timeouts reached the generic error handler.
- **Fix:** throttling maps to 429 with `Retry-After`, outages and timeouts to 503 (`07c3dfc`,
  `3a4d179`); the SDK retries a 429 once instead of nine times, so the user is not left
  waiting (`71912d1`); the web app retries with capped, jittered backoff and honours
  `Retry-After` up to 10 seconds (`658eec4`; `src/api/retryPolicy.ts`), or up to 60 seconds for
  an import.
- **Prevention:** API tests for each mapping; `retryPolicy` tests on mock timers.

### 9. Sample recipes failed to seed on a timeout

- **Symptom:** a new account sometimes got no sample recipes.
- **Found by:** not recorded in the commit.
- **Root cause:** a 408 means Cosmos DB did not answer in time, not that the write failed.
- **Fix:** the whole seeding attempt is retried once; a marker document makes the retry safe
  (`7c6761c`).
- **Prevention:** emulator tests that fail the first requests on purpose
  (`FailFirstRequestsHandler`).

## Data

### 10. Lost updates between two tabs

- **Symptom:** an edit saved from a stale tab silently replaced newer changes.
- **Found by:** not recorded in the commit.
- **Root cause:** saves replaced whatever was stored, with no version check.
- **Fix:** every recipe has an ETag; edits and deletes send `If-Match`, and the API answers
  412 with the current ETag when the recipe changed (`4bcef3e`, `71912d1`). The web app shows
  a "changed elsewhere" dialog that lets the user reload or overwrite (`affcbc4`).
- **Prevention:** API tests for 412; `concurrency` and `saveConflictDialog` web tests.
- **It was still there in the browser-only mode:** the senior reviews of `ed49e2f` (2026-12-22) found
  that recipes kept in the browser, as in the demo, have no version, and a save wrote back the whole
  recipe as that tab had read it. Now only the fields the user changed are written, over the recipe as
  it is stored at that moment, and a recipe deleted in the other tab does not come back
  (`src/api/recipesLocal.ts`, the 22 December sweep). The `recipesLocalTabs` web test covers it.

### 11. Duplicate recipes from a retried save

- **Symptom:** a save that timed out and was retried could create the recipe twice.
- **Found by:** not recorded in the commit.
- **Root cause:** create and import were not idempotent.
- **Fix:** the API honours an `Idempotency-Key`: a replay returns the first result with
  `Idempotent-Replayed`, a reused key with a different body gets 422, and one still in
  progress gets 409 (`30a0e89`). The web app keeps one key per form input, reuses it on every
  retry and on a second click of the same input, and starts a new key after a success
  (`8193d70`). Later, a duplicate and each chunk of an import got the same: the key is kept until
  the copy, or the whole file, is saved (`src/hooks/useSubmissionKeys.ts`). A create or import
  whose recipes were saved now answers with them even if the store is then too busy to mark the
  key completed; before, it answered 429 or 503 (`IdempotencyKeyClaims.cs`).
- **Prevention:** `CosmosIdempotencyTests` against the emulator; `KeyLeftPendingTests` over HTTP;
  `idempotency`, `duplicateKeys` and `importInChunks` web tests.

### 12. Unbounded storage per user

- **Symptom:** one account could store any number of recipes, of any size; `NaN` and
  `Infinity` reached the store and made the idempotency hash throw a 500; `javascript:` links
  were accepted.
- **Found by:** not recorded in the commit.
- **Root cause:** validation checked shape, not size or range.
- **Fix:** link fields must be absolute http(s) URLs and request bodies are size-limited
  (`8f15b33`); at most 1,000 recipes per user, text caps per field, batches over 1.8 MB
  refused with 413, and non-finite numbers treated as missing (`6d1a5ff`). See
  [DATABASE.md](DATABASE.md#limits).
- **Prevention:** `RecipeLimitTests`, `RecipeLimitEndpointTests`, `RecipeBatchLimitTests`.
- **The number was limited, the total size was not:** the senior reviews of `ed49e2f` (2026-12-22)
  worked out that 1,000 recipes of the largest size a request can save are over 1 GB of the free
  database's 25 GB. A user's recipes together are now limited to 20 MB (`RecipeStorageLimit.cs`, the 22
  December sweep). Only a save that holds a large recipe adds up the sizes, and at most two such checks
  run at once, because each holds pages of recipes in memory.
  `RecipeStorageLimitTests`, `RecipeStorageStoreTests`, `StorageLimitEndpointTests` and
  `CosmosStorageLimitTests` cover it.
- **The first queue for those checks let one user block the rest:** it was one line for everybody with
  no time limit, so one person's large saves could hold up everybody else's. A two-user test in the
  review of the change found it, before release. Now each user has one check at a time, and a check that
  has waited 10 seconds is answered 429 with `Retry-After: 5` (`SizeCheckQueue.cs`). A shared queue needs
  a share per user and a longest wait. `SizeCheckQueueTests` and `SizeCheckQueueEndpointTests` cover it.

### 13. Photo and source links could not be cleared

- **Symptom:** emptying the photo or source link in the edit form left the old link in place.
- **Found by:** not recorded in the commit.
- **Root cause:** a blank link was sent as `undefined`, which JSON drops, and the API keeps any
  field it is not sent.
- **Fix:** a blank link is sent as `''` (`7e44ea8`; `src/utils/buildRecipeInput.ts`). The
  owner approved changing the unit test that pinned the old behaviour.
- **Prevention:** an end-to-end test clears both links through the real UI and API.

### 14. A redeploy would have weakened the live database

- **Symptom:** an infrastructure what-if showed a redeploy would turn off automatic failover and
  the TLS 1.2 minimum on the live Cosmos DB account.
- **Found by:** `az deployment group what-if` before deploying.
- **Root cause:** the template left those settings to defaults that differed from the live
  account.
- **Fix:** both are stated in `infra/main.bicep` (`f79ad69`). The same work added continuous
  backup (7-day point-in-time restore) and a `CanNotDelete` lock (`1061d4f`).
- **Prevention:** run a what-if before any infrastructure deploy; the lock stops a delete, even
  `az group delete`, until it is removed on purpose.

## CI and testing

### 15. The Cosmos DB emulator needed a key

- **Symptom:** the emulator tests needed a key, and a stored key is a secret.
- **Found by:** not recorded in the commit.
- **Fix:** CI generates a fresh random key each run and masks it in the log (`ace260c`).
  Locally, you make your own throwaway key ([setup](setup.md#run-the-cosmos-db-tests)).
- **Prevention:** nothing to store, so nothing to leak; gitleaks scans every push to
  `main` and every pull request to it.

### 16. The Cosmos DB emulator crashed under one long run

- **Symptom:** the CI Cosmos DB job failed with timeouts and dropped connections, in tests that
  passed on a re-run.
- **Found by:** CI. One partition and a container warm-up (`26bf77d`) did not stop it, so CI was
  made to dump the emulator's and runner's state on failure (`3883622`).
- **Root cause:** Microsoft's Linux emulator crashes inside its own HTTP stack (not out of
  memory) during a long run; every test after the crash fails.
- **Fix:** the tests run in batches, each on a freshly started emulator
  (`scripts/cosmos-tests-in-batches.sh`, `d5ec16d`).
- **Prevention:** every batch keeps its log, `.trx` and the emulator's log as an artifact for 90
  days, pass or fail, so the next failure can be diagnosed from the first run.

### 17. Logs were thrown away before anyone read them

- **Symptom:** a failed run could not be diagnosed, because the proof loop had discarded its
  output and the script deleted its logs.
- **Found by:** a failed local proof run of the Cosmos DB tests, with nothing left to read.
- **Root cause:** logs were treated as noise.
- **Fix:** nothing deletes test logs; they are kept per run until they are no longer needed.
- **Prevention:** the batch script writes every log to a timestamped folder and never deletes
  it; CI uploads them with `if: always()`.

### 18. The emulator sometimes drops an oversized upload

- **Symptom:** the test that sends Cosmos DB a batch over its 2 MB limit failed now and then.
- **Found by:** the kept logs: in 2 of 9 local runs the emulator closed the connection instead of
  answering 413.
- **Root cause:** an emulator quirk under oversized payloads. The live service was not tested.
- **Fix:** by the owner's decision, the test accepts either refusal and still checks nothing was
  saved (`d5ec16d`). When the next test then failed on the cut connection (11 of 20 soak runs,
  within 30-80 ms), the oversized test got its own client (`6431186`).
- **Prevention:** the reason is recorded in [setup](setup.md#why-the-emulator-tests-are-run-this-way).

### 19. Two large-batch tests still failed in CI

- **Symptom:** the recipe-cap test and the just-under-the-limit test failed in some CI runs.
- **Found by:** a manual 20-run soak workflow (`cosmos-soak.yml`, `362c55c`). Soak 1 (Actions
  run 50728259520): 8 of 20 runs passed. After the own-client fix, soak 2 (Actions run
  50730024158): 14 of 20 passed, with 7 failures in 6 runs, all "response ended prematurely",
  and nothing in the emulator's log.
- **Root cause:** the emulator on GitHub's runners cuts large batch requests; no change on our
  side prevented it.
- **Fix:** with the owner's approval, the two tests (trait `EmulatorLargeBatch`) run in their
  own CI check that reports but cannot fail the run (`6112be2`). Their code and assertions are
  unchanged.
- **Prevention:** the same rules are checked without the emulator by blocking tests
  (`RecipeLimitTests`, `RecipeLimitEndpointTests`, `RecipeBatchLimitTests`).
- **It reached the blocking check too:** on a comment-only commit (`724630a`, Actions run
  50777668541), `Concurrent_writes_are_all_kept` failed with the same "response ended
  prematurely"; it passed on `main`'s runs before and after (`2d32671`, `15522e1`). A pull
  request run that started 25 seconds later (50777740731) failed the same test with the
  emulator's `RequestTimeout (408)` instead, which the retry below does not cover. With the
  owner's approval, on the
  senior reviewers' recommendation, a blocking batch whose every failure is that error now runs
  once more on a fresh emulator. The decision is read from the `.trx`, not the console, and its
  rule has its own tests. Any other failure still fails at once; each retry is a warning, and
  both attempts' logs are kept.
- **Then a crash reached it:** on PR #15 (Actions run 50784888776) the emulator died mid-batch
  ("Last Chance", container exit code 1, memory not exhausted). The test running then lost its
  SSL connection and the six after it got "connection refused"; the retry did not cover that,
  and a manual re-run passed. With the owner's approval the retry now also covers a crash, but
  only when Docker itself reports the emulator container exited or dead after the batch (never
  from the emulator's own log), and only if every failed test failed on one of those
  connection errors. An assertion failure before the crash still fails at once.
- **Then the 408 again:** on 2026-12-21 the senior reviewers recommended, and the owner approved,
  that the retry also cover the 408 that failed run 50777740731, matched only as the exception the
  Cosmos client throws (`CosmosException ... RequestTimeout (408)`). A test that reads a 408
  status and asserts on it is still a failure: `Cosmos_itself_refuses_that_batch` got one in a
  local run that day and is NOT covered. Moving it to the non-blocking job was held back under
  the owner's rule not to weaken tests: it would loosen the gate on an unchanged test.

### 20. A log file name made the test run skip every test

- **Symptom:** the new "only the large-batch tests" mode ran zero tests.
- **Found by:** a local run of both modes before pushing.
- **Root cause:** the batch name `EmulatorLargeBatch=true` went into the `.trx` file name, and
  the test logger rejects `=`; the runner then ran nothing.
- **Fix:** every character in a log file name other than a letter or digit becomes `+`
  (`6112be2`).
- **Prevention:** the script fails any batch that runs zero tests, which is how the run
  showed the problem instead of passing.

### 21. A web test that Node could cancel

- **Symptom:** `requestTimeout.test.mjs` failed now and then in CI.
- **Found by:** CI's Frontend job.
- **Root cause:** in Node, `AbortSignal.timeout`'s timer does not keep the event loop alive,
  so the runner could see nothing pending and cancel the test.
- **Fix:** the test holds an interval open while it waits (`6112be2`). Assertions unchanged.
- **Prevention:** the test runs in CI's Frontend job on every web change.

### 22. A rate-limit test raced the host

- **Symptom:** the test sometimes got `ObjectDisposedException` instead of the validation error.
- **Found by:** CI, on GitHub's Linux runners.
- **Root cause:** the host disposed the app while it was still starting.
- **Fix:** the test runs only the startup validation and asserts the exact
  `OptionsValidationException` (`88d35be`).

### 23. A dependency upgrade would have broken lint

- **Symptom:** Dependabot offered TypeScript 7.
- **Found by:** Dependabot's pull requests, which would have failed lint.
- **Root cause:** typescript-eslint 8 does not load with TypeScript 7.
- **Fix:** Dependabot ignores `>=7` until lint supports it (`e3598d4`).

## Azure and setup

### 24. The External ID tenant rejected the documented SKU

- **Symptom:** Azure refused `Standard`, although the template reference lists it.
- **Found by:** the deployment's error, which asked for `Base`.
- **Fix:** the template uses `Base` (`2fd5968`).

### 25. The External ID tenant rejected its name

- **Symptom:** Azure refused the bare sub-domain.
- **Found by:** the deployment's error.
- **Fix:** the tenant is named `<sub-domain>.onmicrosoft.com` (`b8a0694`).

### 26. The sign-in window never appeared

- **Symptom:** in a terminal embedded in another app, the Windows sign-in window stayed hidden
  and setup hung.
- **Found by:** not recorded in the commit.
- **Fix:** `-UseDeviceCode` signs in with a code instead (`dc9fa21`).

### 27. The deploy identity never matched GitHub's token

- **Symptom:** the deploy failed with `AADSTS700213`.
- **Found by:** the deploy's Azure sign-in failing.
- **Root cause:** GitHub's OIDC subject includes the owner's and repository's numeric ids
  (`<owner>@<id>/<repo>@<id>`), so a federated credential without them never matches.
- **Fix:** the setup script builds the id-qualified subject (`08b2fb8`).

### 28. Sign-in state was lost on the redirect round trip

- **Symptom:** redirect sign-in failed with `in_mem_redirect_unavailable`.
- **Found by:** not recorded in the commit.
- **Root cause:** tokens were kept only in memory, which does not survive a full-page redirect.
- **Fix:** the short-lived redirect state moved to `sessionStorage` and a cookie (`da75fe1`);
  later, MSAL 5 sign-in moved to pop-ups with a `redirect.html` bridge (`287cc70`), and the
  pop-up got five minutes, because a sign-up waiting for an emailed code timed out (`81b35dd`).

### 29. `redirect.html` was never deployed

- **Symptom:** the web deploy did not ship `redirect.html`, the page the sign-in pop-up returns
  to.
- **Found by:** not recorded in the commit.
- **Root cause:** the file was missing from the web deploy's path filter.
- **Fix:** added to `deploy-web.yml` (`1061d4f`).

## Process

### 30. CI ran for documentation changes

- **Symptom:** a commit that changed only `.gitignore` was about to run the whole CI pipeline.
- **Found by:** the owner, who had set the rule that docs deploy and run nothing.
- **Root cause:** the deploy workflows had path filters (`bb76c02`), but CI's own triggers were
  never checked against the same rule when workflows changed.
- **Fix:** CI skips changes that touch only Markdown, `docs/`, `LICENSE` or `.gitignore`
  (`2d32671`). The secret scan still runs on every push to `main` and every pull request
  to it.
- **It happened again:** a commit that changed docs, a Bicep comment and two PowerShell messages
  ran full CI and CodeQL, because "docs" had been read narrowly. CI and CodeQL now also skip
  `infra/`, the PowerShell scripts, local-only config and (for CI) the other workflows, and
  dependency review runs only when a package file or workflow changes.
- **Prevention:** any workflow change now gets every workflow's triggers checked, not only the
  one being edited, and before each commit the changed paths are checked against what they will
  trigger.

### 31. Line endings changed whole files

- **Found by:** not recorded in the commit.
- **Fix:** `.gitattributes` sets what a checkout writes per file type (`e54f80c`), so editors
  and `core.autocrlf` no longer matter.

### 32. Paid features were on by default

- **Found by:** not recorded in the commit.
- **Fix:** monitoring and alerts are opt-in (`1b7e204`), so the app stays at $0 unless the
  owner chooses otherwise.

### 33. A tighter indexing policy that Cosmos DB would have refused

- **Symptom:** after the Cosmos DB indexing policy was narrowed to the queried paths, every
  emulator test failed with 400 "The specified path '/id/?' could not be accepted because it
  overrides system property 'id'". The next infrastructure deploy would have failed the same way.
- **Found by:** running every suite on the combined change before committing (2026-12-21). The
  change and the new policy test were written without the emulator, and that test passed.
- **Root cause:** the policy listed `/id/?`. Cosmos always indexes its system properties and
  refuses a policy that names one. The policy test only checked that every queried path was
  covered, which `/id/?` satisfied.
- **Fix:** `/id/?` removed. The policy test now treats `id` and `_ts` as always indexed and fails
  if either list names them. The emulator tests create their container from the same policy file
  as the infrastructure, so they now prove it is accepted.
- **Prevention:** a change to anything Cosmos reads (indexing policy, queries) runs the emulator
  tests before it is committed, not only the unit tests.

### 34. One user's request could run as the next user

- **Symptom:** if one person signed out and another signed in on the same page, a delete-all or a
  save still in progress could run in the second person's account.
- **Found by:** not recorded in the commit.
- **Root cause:** after a 401 the web app sent the request again with a new token, and asked for
  the token of whoever was signed in by then.
- **Fix:** each request belongs to the session it started in. Once that session has ended the
  request is refused, before a token is asked for and before every attempt (`e6bd0fb`;
  `src/api/authenticatedFetch.ts`). The message says when an earlier attempt may already have
  worked.
- **Prevention:** the `sessionOwnership` and `sessionChangeInHooks` web tests.

### 35. MSAL's override does not cancel every earlier sign-in

- **Symptom:** MSAL 5 cannot see that the user closed the sign-in pop-up, so the Sign In button stayed
  busy for up to five minutes. "Start again" was added for that with MSAL's
  `overrideInteractionInProgress`, but that alone does not make the last pop-up the only one that
  counts: after starting again twice, the second one can still sign somebody in.
- **Found by:** the busy button by the senior reviews of `ed49e2f` (2026-12-22); how the gap in the
  override was found is not recorded.
- **Root cause:** the override cancels the wait for the earlier pop-up, but the end of that wait then
  clears MSAL's "in progress" mark, which by then belongs to the newer sign-in. A third sign-in finds
  no mark and cancels nothing.
- **Fix:** `signInWithEntra` (`src/api/authEntra.ts`, the 22 December sweep) numbers each sign-in and
  refuses every one but the latest, after each wait.
- **Prevention:** the `signInAgainMsal` web test runs this against the installed MSAL, not a fake client,
  so an MSAL update that changes it fails there; `signInAgain` covers the screen.

## The 22 December sweep

Entries 36 to 48 were found by the senior reviews of `ed49e2f` on 2026-12-22, and entries 49 to 51 by
the reviews and the combined test run of the sweep's own changes, before release. All were fixed in the
22 December sweep.

### 36. Text in the recipe form could be lost

- **Symptom:** lines left in the quick-paste box were dropped by Save; a reload or a closed tab dropped
  the whole form without asking; and a 401 on something the app read by itself, such as the meal plan,
  ended the session and closed the form with everything typed in it.
- **Root cause:** the box kept its text to itself, so the form did not know of it; nothing told the
  browser about unsaved text; and every 401 ended the session at once, whatever was on screen.
- **Fix:** the form holds the box's text, so Save includes it and closing asks about it
  (`useQuickPaste.ts`); the browser asks before leaving while something is unsaved
  (`useLeaveWarning.ts`); and such a 401 ends the session only when the form closes, unless a save has
  worked meanwhile (`useExpiryWhileEditing.ts`).
- **Prevention:** the `recipeFormUnsaved` and `expiryWhileEditing` web tests.

### 37. Keyboard and screen reader users lost their place

- **Symptom:** removing an ingredient or a step left the focus nowhere; a refused link was explained far
  from its field; the recipe window did not say whether a recipe was a favorite or a step ticked, nor
  that the servings had changed.
- **Root cause:** a button that disappears takes the focus with it, and those states were only drawn.
- **Fix:** focus moves to the next row's remove button, or to Add (`useRemoveRowFocus.ts`); the message is
  at its field, which gets the focus (`useLinkErrors.ts`, `RecipeLinkField.tsx`); the states are in the
  buttons' semantics, and new servings are announced.
- **The first fix had its own fault:** a held Enter key went on to press the Add button that had just got
  the focus, and added blank rows. The review of the change found it. Buttons that hand the focus on now
  ignore a held Enter (`ignoreHeldEnter.ts`).
- **Prevention:** the `recipeFormFocus` and `recipeWindowStates` web tests.

### 38. Things on screen were cut off, faint or untrue

- **Symptom:** on a phone the delete question was cut off and the header was crowded; some text, control
  outlines and the focus on a checkbox were too faint or invisible; card text was clipped mid-line; and
  the page said "0 saved recipes" while the recipes were still loading.
- **Root cause:** one accent colour served as text, fill and outline, although each needs its own
  contrast; layouts were not checked at 320 pixels; and the count was shown before it was known.
- **Fix:** separate colours for fills, outlines and text (`src/styles.css`); a question that wraps; a More
  menu in the phone header (`AppHeader.tsx`); and counts only once they are known (`RecipeToolbar.tsx`).
- **The first fix had its own fault:** the header spread its buttons over the row, so when New Recipe
  wrapped at 320 pixels the More button went to the right edge, and its menu, which opens to the right,
  ran off the screen. The designer's review of the combined app found it. The buttons now stay together
  at the left (`src/styles.css`), and `narrowScreen.spec.ts` opens the menu.
- **Prevention:** `colorContrast` computes the ratios from the stylesheets in both themes;
  `recipeCollectionControls` and `appHeader`; and `e2e/narrowScreen.spec.ts` in a real browser.

### 39. Selecting text closed the window

- **Symptom:** dragging a text selection out of a window and letting go beside it closed the window.
- **Root cause:** the browser reports that as a click on the backdrop, and any click there closed it.
- **Fix:** a click whose press began inside the window does not close it (`useBackdropClose.ts`).
- **Prevention:** the `backdropClose` web test.

### 40. Scaled amounts that nobody can measure

- **Symptom:** half a cup for 16 servings became "0.156 cup" for 5.
- **Root cause:** the exact number was shown in the unit the recipe was written in.
- **Fix:** the recipe window shows measures a cook has, says "about" when that is noticeably off, and
  never shows zero (`cookingAmounts.ts`). The shopping list still adds up the exact amounts.
- **The first fix had its own fault:** 1 tablespoon scaled to 1 teaspoon was labelled "not scaled",
  because only the number was compared. The review of the change found it. The unit is compared too
  (`IngredientChecklist.tsx`).
- **Prevention:** the `cookingAmounts` web test covers both.
- **The shopping list still showed its exact totals,** "3.04 large egg", and a package's size after the
  package, "can (10.5 oz)", stopped a row from being multiplied. Using the app with the sample
  recipes at other servings found both; the tests had used rows that come out even. The list now shows
  what a cook can measure and still stores the exact total (`shoppingText.ts`). The `shoppingAmounts`
  web test has the rows that were found.

### 41. A recipe from another device was called deleted

- **Symptom:** a recipe added and planned on one device showed as "This recipe was deleted" in the meal
  plan on another.
- **Root cause:** a planned recipe that was not on the list counted as deleted, but the list was only as
  new as the last time it was loaded.
- **Fix:** the list is read once more before the plan says so (`useMissingRecipes.ts`), without undoing a
  save or delete made meanwhile (`refreshRecipes` in `useRecipes.ts`).
- **Prevention:** the `missingRecipes` and `refreshRecipes` web tests.

### 42. The account window was out of date and written for developers

- **Symptom:** the time left on the sign-in did not follow a renewal made by an ordinary request; the text
  spoke of tokens, partition keys and Microsoft Graph; and a user who wanted all shared links to end had
  to do it recipe by recipe.
- **Root cause:** only a renewal made with the window's own button updated the time it shows, and its text
  described how the app is built.
- **Fix:** renewals reach the window (`subscribeToSessionUpdates`, `SignInTimeLeft.tsx`); plain words, with
  "Renew Sign-In" as the button; and Stop All Sharing (`StopAllSharing.tsx`, `DELETE /api/shares`).
- **Prevention:** the `signInAgain` and `stopAllSharing` web tests; `StopAllSharingEndpointTests` and
  `TurnOffAllSharingTests`.

### 43. Pasted and imported recipes were misread or badly explained

- **Symptom:** a greeting became the title, a sign-off became a step, and a recipe card's unit and scale
  buttons became ingredients; a wrong file was answered with "Invalid JSON backup format".
- **Root cause:** the reader judged each line by itself, and the messages named the format, not what to do.
- **Fix:** such lines are judged with the lines beside them (`pastedSurroundings.ts`,
  `pastedCardButtons.ts`), and the import says what is wrong and which file to choose
  (`importMessage.ts`).
- **The first fix had its own fault:** the greeting rule also removed real titles, such as "Hello
  Sunshine". The review of the change found it. A possible greeting is now dropped only when another line
  can be the title.
- **Prevention:** `parsePastedRecipeSurroundings` tests each rule both ways: what goes, and the real text
  most like it, which stays. `importEnds` covers the messages.

### 44. Delete-all did not wait for an import

- **Symptom:** a user who signed out during an import, signed in again and deleted everything could find
  imported recipes back.
- **Root cause:** signing out aborts the import in the browser, but the server may already have the
  request. The abort was taken for the end of the write.
- **Fix:** such a write keeps counting for as long as a request may take, and delete-all waits for it
  (`trackAbortableWrite` in `writesInFlight.ts`). That is an estimate: a slower server can still save it.
- **Prevention:** the `importEnds` web test.

### 45. A database outage after start-up did not show

- **Symptom:** once the API had reached its database, `/api/health` went on saying `ok` whatever happened
  to it. `HEAD` requests, which some monitors send, were answered 401.
- **Root cause:** the database was checked only at start-up, the status was a fixed text, and the route
  took only `GET`, so a `HEAD` fell through to the sign-in rule.
- **Fix:** the database is asked every 5 minutes, and after four failures in a row the status is
  `unavailable` until it answers (`StoreOutageWatch.cs`). The route takes `HEAD`.
- **The first fix had its own gap:** the status stayed `ok` when the database had not been reached since
  start-up, so a restart in the middle of an outage would have looked like a recovery. With the owner's
  approval it says `unavailable` then too (`HealthAndAuthEndpoints.cs`).
- **Prevention:** `StoreOutageWatchTests`, `StartupStoreCheckTests` and `HealthHeadTests`; the
  [uptime monitor](setup.md#8-set-up-the-uptime-monitor) looks for the word, not only for a 200.

### 46. Two small gaps in the API's defences

- **Symptom:** none seen. The id of the samples marker was refused only when it matched exactly, so one
  with `#` or `?` after it could have reached the marker through the store's URL; and responses did not
  carry `X-Content-Type-Options: nosniff`.
- **Root cause:** the other reserved ids were matched by their start, this one was not; the header had
  never been set.
- **Fix:** the marker is matched by its start (`SamplesMarker.cs`), and every response carries the header,
  errors included (`SecurityHeaders.cs`).
- **Prevention:** `SamplesMarkerIdTests` and `SecurityHeadersTests`.

### 47. Two faults that no deploy or dependency check would have seen

- **Symptom:** none yet. An API built for another .NET version than the web app runs would have replaced a
  working API with one that cannot start, and a security advisory in an indirect NuGet package would have
  gone unnoticed.
- **Root cause:** the deploy did not compare the versions, and Dependabot does not cover indirect NuGet
  packages here. `dotnet list package --vulnerable` succeeds whether or not it finds anything.
- **Fix:** `scripts/runtime-guard.py` refuses such a deploy before anything is replaced
  (`deploy-api.yml`), and `nuget-audit.yml` checks every package once a week
  (`scripts/nuget-vulnerabilities.py`). Neither had run on GitHub when this was written.
- **Prevention:** `scripts/test_runtime_guard.py` and `scripts/test_nuget_vulnerabilities.py`, run by CI.
  To move to another .NET version, see [setup](setup.md#move-the-api-to-another-net-version).

### 48. Azure set cookies that the privacy page said were not there

- **Symptom:** the live API's responses set two `ARRAffinity` cookies, while `privacy.html` says that
  RecipeVault keeps no cookies. The web app's own calls should not have stored them: they go to another
  site without `credentials: 'include'`, and browsers then ignore cookies (not tested in a browser).
  Opening an API address directly would have.
- **Root cause:** App Service turns session affinity on unless the template says otherwise.
- **Fix:** `clientAffinityEnabled: false` in `infra/main.bicep`, and the same setting on the live web app
  with `az webapp update --client-affinity-enabled false` (2026-12-22, with the owner's approval). The next
  health response had no cookies and said `ok`.
- **Prevention:** the template states the setting, so provisioning again keeps it off. No test looks at the
  live responses; [setup](setup.md#3-deploy-the-infrastructure) has a one-line check.

### 49. Tests that passed with the fault still there

- **Symptom:** a test of the phone layout repeated the stylesheet's own lines, and passed with the layout
  broken. The DOM used in the web tests gives focus to elements that a browser would not.
- **Root cause:** that DOM computes no layout and is less strict than a browser, so such a test shows what
  was written, not what the user gets.
- **Fix:** the layout is checked in a browser at 320 pixels (`e2e/narrowScreen.spec.ts`), and tests that
  expect focus on a heading, a question or a list also check its `tabindex`.
- **Prevention:** each fix is shown to fail its test before it is applied, and anything about layout is
  tested in a browser.

### 50. Two people fixed the same fault in two places

- **Symptom:** after Clear Filters, one change put the focus on the main area and another on the list of
  recipes. Each passed its own tests.
- **Found by:** the first test run with all the changes together, where one of the two tests failed.
- **Root cause:** the work was divided by file, and this fault showed in two of them.
- **Fix:** the focus goes to the list that takes the button's place (`RecipeGrid.tsx`).
- **Prevention:** when work is divided, all the web and API tests run on the combined change before it is
  committed, as in entry 33.

### 51. A message said nothing had changed without knowing it

- **Symptom:** Stop All Sharing could say "Your links have not changed" after some links had ended.
- **Root cause:** the message looked only at the last answer. The app sends a request again after a 429 or
  a 503, and the earlier attempt may have ended some links before it failed. The first correction left out
  the 429, although the database can be too busy after a link has already ended.
- **Fix:** Stop All Sharing always says that some links may still work, and the Share dialog treats a
  refusal as "nothing changed" only if the request was not sent before (`wasRefused` in `shareApi.ts`).
- **Prevention:** the `stopAllSharing` web test answers a first try with 429 and 503, and the next with 401
  and 403.

## After the sweep

Entries 52 to 56 were fixed in the commit that added them to this page. The reviews of the whole app on
2026-12-22 found 52 to 54; 55 and 56 were known trade-offs until the owner decided to change them. The
reviews before release found the faults in the first fixes of 52 and 53.

### 52. One person could use up the day's outgoing traffic

- **Symptom:** App Service F1 sends at most 165 MB a day, and Microsoft's documentation says that every
  request then gets a 403 until midnight UTC (not tested on this app). One account loading up to 20 MB of
  recipes again and again, or one large shared recipe opened again and again, could use that up.
- **Root cause:** the rate limits counted requests, not bytes. The first fix let several accounts together
  pass the limit for the whole app: their running answers were counted against it, but never cut.
- **Fix:** the API counts the bytes it sends per UTC day, for each user, each address, all shared links and
  the whole app. A spent budget is a 429, and a running answer is cut, except the answer to a save
  (`DailyByteBudget.cs`). A restart sets the counts back to zero, so this makes running out much harder,
  not impossible ([what is left](ARCHITECTURE.md#daily-byte-budgets)).
- **Prevention:** `DailyByteBudgetTests`, one of them with large reads of four accounts at once.

### 53. Older code erased or refused what a newer version stored

- **Symptom:** after a rollback, or in a tab opened before an update, a save would have dropped fields that
  the older code did not know. A stored recipe without a field that the code expected could be a 500.
- **Root cause:** the API and the web app rebuilt a document from the fields they knew. The first fix still
  lost data when ingredients had the same `id`, as imported and older recipes can: only one of them kept
  its unknown fields. Some of the web app's copies of the C# limits were compared by no test, so either
  side could change alone.
- **Fix:** the API keeps unknown fields, matches rows with the same `id` in their order, and has a default
  for each missing field (`StoredShape.cs`, `StoredDefaults.cs`). The web app sends unknown fields of the
  meal plan and shopping list back, or does not save (`storedDocument.ts`).
- **Prevention:** `StoredShapeContract` runs against every store, `newerDocument` covers the web app, and
  `apiLimits` compares the limits with the C# source. The steps for a change are in
  [DATABASE.md](DATABASE.md#changing-stored-data).

### 54. The phone's Back button left the app

- **Symptom:** Back left the app instead of closing the open window, the meal plan or the shopping list.
- **Root cause:** opening them added nothing to the browser's history.
- **Fix:** each open step has one history entry, and Back closes the top one. A form with unsaved text asks
  first, and a window that is busy stays open (`backSteps.ts`, `useBackStep.ts`).
- **Prevention:** the `backSteps` web test, and `e2e/backButton.spec.ts` in a real browser. A new window
  needs `useBackStep` too.

### 55. A reload signed people out

- **Symptom:** every reload ended on the sign-in screen.
- **Root cause:** a design decision: tokens were kept only in memory and never written to the browser's
  storage.
- **Fix:** the owner chose `sessionStorage` (`entraClient.ts`). The price is that the tokens are in the tab as
  plain text until sign-out or until the tab is closed, so a script injected into the page could read them.
  The Content-Security-Policy, which allows only the app's own scripts, guards against that. A restored or
  duplicated tab may still be signed in ([why](ARCHITECTURE.md#why-this-stack)).
- **Prevention:** the `staySignedIn` web test runs this over the installed MSAL: a reload stays signed in as
  the same person, and sign-out, expiry and damaged data leave nothing stored.

### 56. One reported link could not simply be taken down

- **Symptom:** the only setting that stopped a reported link paused sharing for everyone. Removing one link
  meant deleting records in the database by hand, with a data role that even the subscription's owner does
  not have by default.
- **Root cause:** sharing had one switch for all links, and none for one.
- **Fix:** `Sharing:BlockedLinks` lists the hashes of blocked links. Such a link answers like one that never
  existed, and the others keep working (`SharingOptions.cs`). A mistake in the list pauses all sharing, so
  that no link stays open by accident. The author can still make a new link. The
  [steps](setup.md#take-down-a-reported-link) have not been tried on the live site.
- **Prevention:** `BlockedLinksTests`. The provisioning script passes the list on, because a deployment
  without it would open the links again.

## The second release after the sweep

Entries 57 to 62 were fixed in the commit that added them to this page. The senior reviews of 2026-12-22
found 57 to 61; 62 turned up on 2026-12-23, when the parts of the release were combined. Entry 63 was fixed
in `14ef2f6`, the commit that added entries 52 to 56, but was not written down then.

### 57. The form stayed locked while the sign-in was renewed

- **Symptom:** when a save needed a Microsoft window to renew the sign-in and the user had closed that window,
  the recipe form stayed at "Saving..." for up to five minutes, with Save and Cancel disabled. Only a reload
  ended it sooner, and that lost the text.
- **Root cause:** the page cannot see that the window was closed, and MSAL waits five minutes for it. The
  sign-in screen had a way out ("Start again"); a renewal in the middle of the app had none.
- **Fix:** all requests share one renewal (`authRenewal.ts`). After 5 seconds a dialog offers to open the
  window again or to go back (`RenewSignInDialog.tsx`). Going back sends nothing and keeps what was typed.
- **Prevention:** the `renewSignIn` web test runs this in the real app over the installed MSAL, late answers
  of a closed window included.

### 58. Importing a backup made copies without asking

- **Symptom:** importing a file whose recipes were still in the list added every one of them again.
- **Root cause:** the idempotency keys guard only against a repeat of the same request, and are forgotten
  when an import is complete or the page is reloaded. Nothing compared the file with the list.
- **Fix:** the app compares them before it sends anything, and asks whether to import only what is new, all
  of it, or nothing (`importRepeats.ts`, `ImportRepeatsDialog.tsx`). An import that stopped half-way is not
  compared again, because the list then holds the part already saved (`unfinishedImports.ts`).
- **Prevention:** the `importRepeats` and `importRepeatsApp` web tests. A recipe that was changed since the
  backup still counts as new, and the question says so.

### 59. A shopping list edit was lost when the item changed elsewhere

- **Symptom:** while somebody was typing in an item's edit form, another device checked the item off or
  deleted it, and the form closed with the text in it.
- **Root cause:** the form belonged to its line on screen. A checked item moves to the Done group, so its
  line was removed and drawn anew there, without the form.
- **Fix:** the list itself keeps which forms are open and shows them in their place (`openEdits.ts`). The
  form says what happened elsewhere, and saving keeps the check or adds the deleted item again.
- **Prevention:** `shoppingListView` changes the list under an open form in each of these ways.

### 60. A database fault took longer than the app waits

- **Symptom:** when the database could not be reached, the web app gave up on each try after its own 30
  seconds, before the API had answered. When the lookup of the database's address or the credential for it
  failed, the API answered 500, which the app does not send again.
- **Root cause:** nothing limited a call to the database. Left to itself the SDK goes on for 30 to 37 seconds
  when the connection is refused or dropped, and for about 250 when the lookup of the data's address fails
  (measured with a fake front end). And only the database's own answers were turned into a 503, not faults
  that come before it is asked.
- **Fix:** each call is given up on after 20 seconds and becomes a 503 (`CosmosCallLimit.cs`), and so do a
  failed lookup and a missing credential (`CosmosStoreFailures.cs`). The limit is for one call, so reading a
  long list is not cut off.
- **Prevention:** `CosmosCallLimitTests` holds every store call to the limit and the limit below the web
  app's 30 seconds; `WritesPastTheLimitTests` shows that a write stored too late is neither doubled nor lost.

### 61. Asking for an account's deletion meant writing on a public page

- **Symptom:** the privacy page sent people who wanted their account deleted to the project's public GitHub
  issues, where asking shows everyone that they have an account. It warned them to write no personal details,
  so it still had to be agreed how to confirm the account in private.
- **Root cause:** the app had no private way to reach the person who runs it, although it already had an
  address for reports of shared recipes.
- **Fix:** signed-in users can show that address in their account window and open a prepared email from there
  (`AccountContact.tsx`, `contactEmail` in `GET /api/auth/me`). The privacy page describes this, and
  [setup](setup.md#delete-a-users-sign-in-account) has the steps for the person who runs the app.
- **Prevention:** `ContactEmailTests` (nobody gets the address without signing in) and the `accountContact`
  web test, which also checks that the privacy page sends nobody to a public page to delete an account.

### 62. A test failed now and then while the API was stopping

- **Symptom:** one test failed in some runs and passed in others.
- **Root cause:** a fault in the code, not in the test. When a database error reached the background check
  while the API was shutting down, `StoreAttempt.cs` let it out as an error, and the host threw it out of its
  own stop. It depended on which came first, the error or the shutdown.
- **Fix:** an error during a shutdown now ends the check as the cancellation it is part of, with the error
  kept inside.
- **Prevention:** `StoreAttemptTests` forces the order instead of waiting for it to happen.

### 63. The dev server watched every copy of the repository

- **Symptom:** with 16 git worktrees under `.claude/worktrees`, the first page of `npm run dev` came about 15
  seconds late. It was found on 2026-12-23, when a browser test took three to four times as long as before.
- **Root cause:** Vite watches the whole project folder, and each worktree is a full copy of it.
- **Fix:** `vite.config.ts` leaves this checkout's own `.claude` folder out. A pattern for any `.claude`
  would also have matched every file of a dev server that runs inside a worktree.
- **Prevention:** the reason is written beside the setting. No test measures the start.

### 64. Two new tests passed on Windows and failed in CI

- **Symptom:** two cases of `CosmosCallLimitTests` passed locally and failed in CI on `d358b32`, which held
  that release back. The app itself was not at fault.
- **Root cause:** on Windows the Cosmos DB SDK works out the plan of an `ORDER BY` query itself, with a native
  library (`Microsoft.Azure.Cosmos.ServiceInterop.dll`). On Linux it asks the database for the plan, and the
  tests' fake database (`HeldCosmosContainer`) answered that request as if it were the query.
- **Fix:** the fake answers the request for the plan. The tests themselves did not change.
- **Prevention:** to take the Linux path on Windows, copy the test project's output, delete that library from
  the copy and run the tests there. This showed the same two failures, and that the fix ends them.

### 65. A traffic limit test sometimes looked too early

- **Symptom:** `DailyByteBudgetTests.A_running_list_counts_before_it_is_finished` failed in one local run and
  passed in the next eight: the second list was answered instead of refused.
- **Root cause:** the test, not the limit. Every byte is counted before it is sent, but a list goes out in
  two writes, first 486 bytes and then 2 MB. The test asked for the second list as soon as the headers of the
  first arrived, and they come with the 486 bytes.
- **Fix:** with the owner's approval, the test waits until the megabytes are counted. The first list is still
  unread then, so the test still shows that a list counts before it is finished.
- **Prevention:** the cause was shown by holding one write back, not by running the test until it failed.

### 66. A new test brought the emulator crash back

- **Symptom:** the blocking Cosmos DB check failed on `8ba219f`, and so did its automatic retry, so nothing was
  deployed. A rerun passed.
- **Root cause:** a test added in `14ef2f6` saved a recipe of 1 MB. The emulator dropped the connection at that
  save in the first try. In the second it exited at that moment, and the 69 tests after it failed too. The same
  fault had already moved two other tests with large saves out of the blocking check.
- **Fix:** the test saves 50 KB. It is about fields that an older version does not know counting towards the
  size, and the app measures a recipe before it sends anything, so it never needed 1 MB. With either size check
  broken on purpose, the test still fails.
- **Prevention:** `CosmosStoredShapeTests` refuses to put a document of more than 60 KB in the emulator
  directly. A save through the repository is not held to that.

### 67. The meal plan's servings were lost when cooking

- **Symptom:** a recipe for 6, planned for 12, opened from the meal plan with the amounts for 6, although the
  shopping list had bought for 12. Amounts inside the steps never change, and nothing said so.
- **Root cause:** the plan passed on the recipe and not the servings, and no test opened a recipe from the plan
  and looked at its amounts.
- **Fix:** a recipe opened from the plan shows the planned servings. While they differ from the recipe's own,
  a line above the steps and the notes says how many servings their amounts are for.
- **Prevention:** `cookingInApp.test.mjs` opens recipes from the plan in the real app.

### 68. A blocked Microsoft window left a form that could not be saved

- **Symptom:** when only a Microsoft window could renew the sign-in and the browser blocked it, every Save
  ended in "Authentication required". Signing in again meant closing the form and losing what was typed.
- **Root cause:** a blocked window counted as a failed renewal, so the request went out without a token. MSAL
  also reports no answer in its hidden frame as `timed_out`, for which no window was tried at all.
- **Fix:** both lead to the dialog that already offered to open the window again. The save waits, and a click
  there may open the window.
- **Prevention:** `renewSignIn.test.mjs` blocks the window over the installed MSAL, more than once in a row,
  and checks that going back keeps the text and that the dialog does not come back by itself.

### 69. A spent daily limit looked healthy

- **Symptom:** once the whole app's daily limit for recipe lists was spent, nobody's recipes would load until
  midnight UTC, while `/api/health` went on saying `"ok"`. Found by reading the code, before it happened.
- **Root cause:** the health check looked only at whether the database answers.
- **Fix:** the status is then `"limited"`, which the uptime monitor and `keep-warm.yml` report.
- **Prevention:** `DailyByteBudgetTests` checks the status before, during and after, and that one user's own
  limit does not change it.

### 70. The written undo did not work for a large release

- **Symptom:** [Undo a bad deploy](setup.md#undo-a-bad-deploy) said to revert the bad commit. Tried in a copy,
  that conflicted in 10 files for `d358b32` and in 28 for `14ef2f6`.
- **Root cause:** later commits had changed the same lines, and the steps had never been tried.
- **Fix:** the steps now undo everything after the last good commit. In the copy, that gave exactly the files
  of that commit. The restore guide also says now how to get access to the data.
- **Prevention:** both guides say which steps were tried and which were not.

### 71. Two lists of recipe fields could miss a new one

- **Symptom:** none yet. Duplicate and the demo's storage name every recipe field by hand, and nothing warned
  about a new optional field that was left out: it would have been lost without a message.
- **Root cause:** TypeScript accepts an object without an optional field.
- **Fix:** both lists are checked with `satisfies Record<keyof ..., unknown>`, which wants every field.
- **Prevention:** the type-check in CI. With a made-up field added to a copy, it failed in both places.

### 72. A test failed when it was the first to start on a new machine

- **Symptom:** a case of `StoreUnreachableTests` failed in CI on `1457710` and held that release back. The app
  itself was not at fault, and the version before it can fail in the same way.
- **Root cause:** the first API that starts on a machine without ASP.NET data protection keys makes them and
  logs a warning that they are not encrypted. This test wants exactly one warning in its log, so it failed when
  its API was that first one. A developer's machine has the keys already.
- **Fix:** `KeysInMemory.cs` gives every API the tests start its own keys, in memory. The tests themselves did
  not change. .NET's own setting for throwaway keys would not do: the host still loads the machine's keys.
- **Prevention:** `KeysInMemoryTests` checks an API from the tests' shared set-up and one without it. A new
  container is a machine without keys, so the fault can be repeated there.

### 73. Two web tests failed now and then

- **Symptom:** a test of the shared page sometimes read the tab's old name. The browser test that picks a photo
  failed once in CI on `5fdabc2` and held that release back: `img.decode()` rejected with an EncodingError, while
  the screenshot taken a moment later shows the photo.
- **Root cause:** the shared page named its tab in an effect that React runs after the recipe is on the page, so
  for a moment the name was the old one. For the photo it is not proven. The app did not swap the picture: its
  address was the same before and after. In 145 saves, some with a slowed processor, all 290 pictures shown decoded.
- **Fix:** the name is set in a layout effect, together with the page. The photo step waits for the picture to
  load and draws it, without `decode()`. A picture that did not load has no size there, and one that is cut off
  has the wrong color in its last corner, so both still fail.
- **Prevention:** a test reads the tab's name at the moment the recipe appears. It failed every time before the fix.

### 74. The app waited for Google's fonts

- **Symptom:** on 28 December different browser tests timed out from run to run on unchanged code. The browser of
  everyone who opened the app also contacted Google, which the owner had not been told in so many words.
- **Found by:** the traces of the failed tests, where requests to Google's two font hosts hung for 7 to 30 seconds
  while the app's own files loaded in under half a second.
- **Root cause:** `index.html` had linked Google Fonts since the first version of the code (`fd0b6aa`).
- **Fix:** the four font files are part of the site (`src/fonts.css`, `d361f56`). The content policy no longer allows
  any other site for styles or fonts.
- **Prevention:** `ownFonts.test.mjs` fails when a page, a stylesheet or the content policy names another site for
  them, and the browser tests no longer make an exception for Google. A new outside tool, package or service is put to
  the owner first.

### 75. Hidden buttons lay past the edge of a narrow screen

- **Symptom:** while items on the shopping list were being made draggable, the browser test at 320 px found buttons
  partly off the screen. Nothing was visible: they were the arrows, hidden until they are asked for.
- **Root cause:** the box that hides them is 1 px wide and lined its buttons up from its end, so they reached out of
  it to the left.
- **Fix:** while hidden, they line up from its start (`d361f56`).
- **Prevention:** `narrowScreen.spec.ts`, which had been there before and did not change.

### 76. A tap was lost after an edit saved with Enter

- **Symptom:** in the same change, on a phone, the first tap after such an edit did nothing.
- **Found by:** the designer's review, in a real browser, before release.
- **Root cause:** focus went back to the item's menu button and counted as keyboard focus, which opened the item's
  arrows. The next tap closed them, and the page moved up under the finger.
- **Fix:** only the arrows and the grip open the arrows (`d361f56`).
- **Prevention:** a browser test in `shoppingListDrag.spec.ts`, which fails without the fix.

### 77. An item dropped above a deleted one went back

- **Symptom:** in the same change, an item dropped right above an open edit form did not move when the form's item had
  been deleted on another device.
- **Found by:** writing the tests for dragging, before release.
- **Root cause:** the drop looked for its place by the next row, which was no longer on the list.
- **Fix:** it goes by the next row that is still on the list, or to the end (`d361f56`).
- **Prevention:** a test in `shoppingListDrag.test.mjs` for both cases.

### 78. A shared link did not open in some supported browsers

- **Symptom:** in Chrome 111-115, Firefox 114-123 and Safari 16.4-17.3 every shared link failed.
- **Found by:** a senior review of the released code.
- **Root cause:** `shareApi.ts` called `AbortSignal.any`, which they lack. The app had a replacement
  (`anySignal.ts`), and a test had pinned the failure.
- **Fix:** it uses the replacement. The owner approved changing that test, which now reads a recipe without
  `AbortSignal.any`.
- **Prevention:** that test. A test that pins a failure needs a reason that still holds.

### 79. An open recipe kept its old text during an import

- **Symptom:** a recipe left open while its picture was imported, then edited and saved, could undo a change
  made on another device.
- **Found by:** a senior review of the released code; then reproduced in a test.
- **Root cause:** the open recipe was a second copy. The import updated the list and the version, not the copy.
- **Fix:** the open recipe is looked up in the list (`App.tsx`).
- **Prevention:** `importBehindOpenRecipe.test.mjs`. Keep one copy of what can change.

### 80. A fault while drawing the page left it blank

- **Symptom:** none reported. Any such fault would have shown an empty page, without a way on.
- **Found by:** a senior review of the released code.
- **Root cause:** React removes the whole page when nothing catches the error.
- **Fix:** `PageErrorBoundary.tsx` shows a message and a Reload button, and logs the error.
- **Prevention:** `pageErrorBoundary.test.mjs`, through `main.tsx` itself.

### 81. One Escape closed two windows

- **Symptom:** Escape on the question of an import also closed the Share window under it, and with it a link
  that is shown only once.
- **Found by:** a senior review of the released code; then reproduced in a test.
- **Root cause:** each window listened for Escape in its own way, and two on the same target both heard it.
- **Fix:** one hook, `useDialogEscape.ts`: only the window on top reacts.
- **Prevention:** `dialogEscape.test.mjs` tries every pair of the windows that use the hook. The window that
  renews the sign-in keeps its own listener, because it is drawn over all of them. A share link pasted while
  it is open is the one case left: Escape then goes back from the renewal first.

### 82. A picture could stay behind when its recipe was deleted

- **Symptom:** none reported. If the API stopped between the two steps, the picture stayed stored and counted
  toward the user's limit.
- **Found by:** a senior review of every operation that writes more than one record.
- **Root cause:** the recipe and its picture were deleted one after the other.
- **Fix:** one Cosmos DB batch for both (`CosmosRecipeDeletion.cs`).
- **Prevention:** unit tests that look at the batch as sent, and tests against the emulator. Records in the same
  partition that belong together are written and deleted together.

### 83. A sign-in service that hangs kept requests waiting

- **Symptom:** none reported. The API could wait 60 seconds for Entra's signing keys, twice, while the web app
  gives up after 30.
- **Found by:** a senior review of the released code.
- **Root cause:** the library's own limit was never changed.
- **Fix:** 10 seconds for each request (`AuthenticationSetup.cs`). Several requests at once, with no keys cached
  yet, still wait for one another.
- **Prevention:** a test with a tenant that never answers.

### 84. A lost answer could lead to a second copy of a new recipe

- **Symptom:** none reported. If a new recipe was saved but the answer was lost, the form said only that the
  service could not be reached. Changing the text and saving again made a second recipe.
- **Found by:** a senior review of what a lost answer leaves behind.
- **Root cause:** a changed recipe is a new request with a new `Idempotency-Key`, and nothing told the user.
- **Fix:** the form says that the recipe may or may not be saved, and that saving it again without changes
  cannot make a second copy (`formSaveErrorMessage`). It says so after a lost connection, after a timeout, and
  after a server error that followed a try without an answer.
- **Prevention:** `plainMessages.test.mjs`.

Entries 85 to 91 were fixed in the commit that added them to this page.

### 85. The tags crowded the recipe form

- **Symptom:** the form showed every tag and holiday as a button at once.
- **Found by:** the owner.
- **Root cause:** every choice was drawn, so the form grew with each new tag.
- **Fix:** a field that offers matches while you type, built from the same component as the search bar
  (`ChipBox.tsx`). An open recipe's tags can be tapped to see every recipe with that tag.
- **Prevention:** `recipeTagBox.test.mjs` and `tapTag.test.mjs`. A list that grows with the data is searched,
  not shown whole.

### 86. A pasted recipe without headings lost or moved lines

- **Symptom:** in the first version of this change, some ingredients became steps, and some lines vanished: a
  second list, a list ended by a full stop, or a line such as `3h`.
- **Found by:** QA and a senior engineer, with recipes the author had not tried, before release.
- **Root cause:** the reader was built around one example, and dropped what it did not recognise.
- **Fix:** a line it is unsure of is kept, and a guess tells the user to check the ingredients and steps.
- **Prevention:** `parsePastedRecipeUnheaded.test.mjs` shuffles 8,000 recipes from a fixed seed. In those
  read by guessing, over 1,000, no word may be lost unless a warning says that a long description was left out.
- **Still open:** with a `Tips:` line between the ingredients and a heading for the steps, the lines above it are
  left out, as before this change. The form then says that no ingredients were found.

### 87. Hashtags that were words of a step were cut

- **Symptom:** in the same change, `Top with fresh #basil #mint` became `Top with fresh`, without a warning.
- **Found by:** QA's second round, before release.
- **Root cause:** two or more hashtags at the end of a line were always taken for the post's own.
- **Fix:** they are left out only after a finished sentence, or on a line of their own (`pastedPageLines.ts`).
- **Prevention:** that line is in `parsePastedRecipeUnheaded.test.mjs`.

### 88. Two rules for the same tag disagreed

- **Symptom:** none reported. An imported tag `# christmas` was not taken for Christmas, so both would be offered.
- **Found by:** a senior architect's review, by running both rules on the same text.
- **Root cause:** one rule removed the space after the `#` and the other did not.
- **Fix:** `holidays.ts` removes it too.
- **Prevention:** `holidays.test.mjs`.

### 89. A small file could freeze the tab

- **Symptom:** none reported. A 31 KB picture of 16,000 x 16,000 pixels took 1.4 seconds to open, and the page
  could stall meanwhile. It could not run code.
- **Found by:** a security review the owner asked for, with hostile pictures.
- **Root cause:** the size of the file was limited, but not the number of pixels, which was read only after the
  picture was decoded.
- **Fix:** `shrinkPhoto.ts` reads the width and height first, and refuses too many pixels. CodeQL stopped the
  first version of this fix (`js/xss-through-dom`), which set the picture's address in a helper. It was a false
  alarm, as the browser makes that address itself. It is now set where the `<img>` is made; no alert was dismissed.
- **Prevention:** `shrinkPhotoPixels.test.mjs`. Limit what a file becomes, not only its size.

### 90. New tests passed with the code broken

- **Symptom:** in the same change, 8 of 27 deliberate faults in the tag code, and 8 of 29 in the paste reader,
  failed no test. One made the reader slow on purpose, and the speed test still passed.
- **Found by:** the architect, by breaking the code on purpose.
- **Root cause:** the tests covered the result, but not each rule behind it.
- **Fix:** an example for each paste rule, checked by breaking the rule again, and tests for the tag faults. Two
  tests or checks that only repeated others were removed.
- **Prevention:** the last step of a review of new tests is to break the code and see them fail.

### 91. The browser tests did not start

- **Symptom:** the browser tests stopped before the first test: "Found another Vite dev process for this project".
- **Found by:** the full test run.
- **Root cause:** a preview of the app was still running from the same folder, and Vite allows one at a time.
- **Fix:** the preview was stopped. The lock was not bypassed.
- **Prevention:** stop your own `npm run dev` before `npm run test:e2e`.

## Sign-in, set-up and Recently deleted

Entries 92 to 109 cover the work from public recipes to the move to PostgreSQL on 1 January 2027. Each says whether
the fault was in the app, in a tool or only in the tests.

### 92. An unreadable sign-in token was logged as a server fault

- **Symptom:** none reported. A request with a sign-in token that is not readable text got a 500 and an error in the
  log, on every endpoint, also `/api/health`. It should be a plain 401, or no matter at all where no sign-in is needed.
- **Found by:** a red team review. It also found that the first version of the fix missed tokens of five parts.
- **Root cause:** a fault of the app, and it was live. The sign-in library reports such a token with a general
  `ArgumentException` or `FormatException`, and the app took both for a fault of its own.
- **Fix:** after such a failure the app reads the token once more, to tell a bad token from a real fault
  (`AuthenticationSetup.cs`, `b15d2cd`). Refusing one took 2.2 to 2.5 ms of processor time before and 1.0 to 1.1 ms
  after, on a busy development computer. The free plan has 60 processor minutes a day.
- **Prevention:** `UnreadableTokenTests`. An outage of the sign-in service is still a logged 500, and a test holds that.

### 93. Some browsers got IDs from `Math.random`

- **Symptom:** none reported.
- **Found by:** CodeQL (`js/insecure-randomness`), on `main` after a release.
- **Root cause:** a fault of the app, and it was live. Where the browser has no `crypto.randomUUID`, `makeId` fell
  back to `Math.random`, which can be guessed and can repeat.
- **Fix:** the fallback uses `crypto.getRandomValues` (`src/utils/format.ts`, `b0ca742`). The alert closed as fixed,
  not dismissed.
- **Prevention:** a test in `format.test.mjs` takes `randomUUID` away. "CodeQL passed" means no open alert, not a
  green run.

### 94. The set-up script could open a blocked link again

- **Symptom:** none reported. A shared link that was blocked while the script waited for an answer would have worked
  again after the deployment.
- **Found by:** independent QA, by changing the live settings during each question.
- **Root cause:** a fault of the script, not of the app. A deployment sets every setting, so the script sends the live
  ones again. It had read them before its questions, and they could be old by the time it deployed.
- **Fix:** the settings are read again right before the deployment (`provision-azure.ps1`, `live-settings.ps1`,
  `43d926c`). The same review found that checks that ignore case took the Kelvin sign for a `k`; they no longer do.
- **Prevention:** `test_provision_azure.ps1` changes the live settings at each question, and has the Kelvin sign.

### 95. Delete My Data left links open while it erased

- **Symptom:** none reported; found before release. Erasing the recipes kept for Undo can take most of a minute. Until
  it was done, shared links and public copies still worked.
- **Found by:** a senior database engineer's review.
- **Root cause:** a fault of the app. The slow step came before the one that ends what others can see.
- **Fix:** links and public copies end first (`43d926c`). The erasing is also paced, because emptying 100 kept recipes
  cost 6,355 request units on the Cosmos DB emulator and would have left nothing for other users
  (`CosmosErasePace.cs`).
- **Prevention:** `DeletedRecipeServiceTests` lets the erasing fail, and checks that nothing is public or shared by
  then. `CosmosErasePaceTests` covers the pace.

## PostgreSQL, before it went live

### 96. The health check would have kept the database awake

- **Symptom:** none; found before any code was written.
- **Found by:** the plan for the move, which went through the limits of Neon's free plan one by one.
- **Root cause:** the app asked its database every five minutes whether it was there. That costs nothing on Cosmos DB,
  but Neon sleeps only after five quiet minutes. Awake all month is about 180 compute-hours, and the plan has 100.
- **Fix:** on PostgreSQL nothing is asked on a timer while all is well. A request that fails because of the database
  starts the checks, which get rarer until it answers (`StoreFailureWatch.cs`, `8b19cc0`).
- **Prevention:** `StoreFailureWatchTests`, and `IdleAndStartTests`, which asks the health check all the while and
  counts what reaches the database.

### 97. A refused change read the whole recipe

- **Symptom:** none reported; found before release. Ten deletes with an outdated version read 3,007,580 bytes from the
  database for one recipe of about 300 kB.
- **Found by:** the security engineer's second review of the daily limits.
- **Root cause:** a fault of the app. It loaded the recipe to compare its version. Neon's free plan allows 5 GB of
  traffic a month, and deletes are never refused for a daily limit, so their cost had no end.
- **Fix:** only the version is read first (`DocumentSql.LockAt`, `IRecipeRepository.GetVersionAsync`, `8b19cc0`). The
  same ten deletes read 1,310 bytes, and a refused save 346 instead of 300,793. Removing a photo that is not there
  answered with the whole recipe, also without a limit; it now counts as a save.
- **Prevention:** `BytesReadTests`, `RecipeVersionReadTests` and `DeleteUsageTests` count the bytes.
  `NeverRefusedRoutesTests` keeps the list of every route that deletes.

### 98. Answers that nobody read kept others waiting

- **Symptom:** none reported; found before release. While some answers were not being read, other requests of the same
  user, or other visitors of shared links, got a 429.
- **Found by:** the security engineer's third review of the daily limits.
- **Root cause:** a fault of the app's new daily limits. A request kept its turn until its answer was sent, though it
  had long finished with the database.
- **Fix:** the turn is given back once nothing more is read from the database (`CallerTurns.cs`, `8b19cc0`).
- **Prevention:** `StalledDownloadTests`; both tests failed without the fix.

### 99. A wrong PostgreSQL setting would have blocked the way back

- **Symptom:** none; found before release. With a wrong value in a setting for the limits or backups, the app failed
  also when it ran on Cosmos DB. Going back would have failed at the moment it was needed.
- **Found by:** the senior engineer's review of the whole change.
- **Root cause:** a fault of the app. Settings that only PostgreSQL uses were checked whatever the database.
- **Fix:** they count only with PostgreSQL (`8b19cc0`).
- **Prevention:** `DatabaseTrafficTests.The_way_back_to_Cosmos_is_open_with_a_bad_setting`, and
  `BackupHeaderTests.A_setting_that_is_no_number_does_not_stop_it`.

### 100. One call to a silent database took 26 seconds

- **Symptom:** none reported; found before release. The limit for one call is 20 seconds, so that the API gives up
  before the web app does.
- **Found by:** measuring against a network that falls silent.
- **Root cause:** a fault of the app. The driver's time limit starts anew with each command, and one call can send
  several.
- **Fix:** the whole call has a limit of its own (`PostgresCallLimit.cs`, `8b19cc0`).
- **Prevention:** `SilentNetworkTests`. See [107](#107-one-answer-came-after-2004-seconds) for what was left.

### 101. Two guards did not guard

- **Symptom:** none; the code was right, but the tests would not have noticed if it were not. With the user filter
  taken out of the delete of many documents, all 369 PostgreSQL storage tests of that time still passed. And the test
  that reads the Cosmos DB queries in the code did not see a query with a value put into its text.
- **Found by:** a senior review, by taking the filter out, and a database engineer, by reading the code.
- **Root cause:** faults of the tests. No test had a second user's documents beside that delete, and the search for
  queries compared the wrong part of such a text.
- **Fix:** `DeleteManyTests` and a case in `IsolationTests` (`8b19cc0`). The search looks at the contents (`43d926c`).
- **Prevention:** 18 guards in the PostgreSQL store were taken out one by one, and a test failed each time.
  `CosmosIndexingPolicyTests.The_search_finds_an_interpolated_query` tests the search itself.

## The first run on Linux

The PostgreSQL tests had always passed on Windows. Their first run on GitHub, on Linux, failed 2 of 1,049 tests. One
had found a fault in a tool, the other was a fault of the test, and looking into that one found a fault in the app.

### 102. A restore that was stopped said the connection was lost

- **Symptom:** stopping a restore while it was sending gave "Exception while writing to stream". Nothing was restored,
  as intended, but the message named the wrong reason.
- **Found by:** the first CI run on Linux (`BackupRestoreFaultTests`).
- **Root cause:** a fault of the restore code. The driver wraps a stop that comes while it writes in an error of its
  own.
- **Fix:** if a stop was asked for, it is reported as a stop, with the driver's error inside (`BackupRestore.cs`,
  `b0ca742`). About 38,000 stopped calls of the app's own stores were tried too, and none was wrapped.
- **Prevention:** the test that failed, `One_that_is_stopped_while_it_sends_says_so_and_leaves_nothing`, unchanged. It
  is a weak guard: a review took the fix out, and the test still passed every time.

### 103. A silent database held up every other request

- **Symptom:** none reported; found before the move. On one processor, one stuck command held up other work for 0.81
  to 0.93 seconds.
- **Found by:** looking into the other failure of that run ([104](#104-two-api-tests-tripped-over-their-own-set-up)).
- **Root cause:** a fault of the app. When a command gives up, the driver cancels it over a second connection, and a
  thread waits for that, for up to ten seconds. A small server starts with few threads.
- **Fix:** with PostgreSQL the app lets .NET start at least 32 threads at once when they are needed. None is kept
  waiting (`PostgresThreads.cs`, `b0ca742`). The same measurement then gave 0.00 seconds.
- **Prevention:** `PostgresThreadsTests` and `ThreadTests` hold the setting. There is no test of the stall itself: the
  one that was tried passed 4 of 4 times without the fix, so it proved nothing.

### 104. Two API tests tripped over their own set-up

- **Symptom:** a test that takes every connection got 503 where it expected 201, on GitHub. Another failed once on
  Linux on the developer's computer with "address already in use".
- **Found by:** the first CI run on Linux, and a local run on Linux.
- **Root cause:** faults of the tests only. The first had about a second to spare, and its stand-in for the network
  shared its threads with the app. The second asked for any free port, but `UseKestrel(0)` takes port 5000, which
  another test was most likely using.
- **Fix:** the first holds the database itself back and has more time; its assertions are the same. The others ask the
  system for a free port (`FreePort.cs`). Both in `b0ca742`.
- **Prevention:** the first passed 12 of 12 times on two processors.

## The soaks before the move

All PostgreSQL tests (stores, whole API, copy tool and restore tool) ran on 20 machines at once on GitHub before the
move. Three soaks failed, each for another reason, and the fourth passed 20 of 20. No assertion was loosened.

### 105. A stopped backup sometimes finished first

- **Symptom:** 1 of 20 runs failed, in `BackupTriggerTests.One_that_was_stopped_with_the_app_is_no_failed_try`.
- **Found by:** the first soak.
- **Root cause:** a fault of the tests only. Two tests let the backup go on before the stop had reached it, so now and
  then it was done before it could be stopped.
- **Fix:** the held write waits for the stop itself (`BackupSetUp.cs`, `a046600`).
- **Prevention:** a test waits for the event it needs, not for the moment before it.

### 106. The backup tests failed before 11:00 UTC

- **Symptom:** 20 of 20 runs failed, in `BackupRunTests.Two_at_once_make_one`, and after it a test that found no free
  connection, most likely because the first had left one in use.
- **Found by:** the second soak, which ran at 01:00 UTC. All runs before it had been later in the day.
- **Root cause:** a fault of the tests only. Their clock stood at noon of the current day, but the system dates a file
  by the real clock. Before 11:00 UTC a file still being written looked over an hour old, and was cleared away as left
  behind. Windows refuses to delete a file in use, so only Linux showed it. The app uses one clock for both.
- **Fix:** the tests have a fixed day, long past, so a new file never looks old (`BackupSetUp.cs`, `d09abdb`).
- **Prevention:** checked on Linux at the hour that failed: the old tests fail there and the new ones pass.

### 107. One answer came after 20.04 seconds

- **Symptom:** 1 of the same 20 runs also failed in `SilentNetworkTests`: the answer came after 20.04 seconds, and the
  limit is 20.
- **Found by:** the second soak.
- **Root cause:** not known. The waits that the app and the driver set add up to 19 seconds. Why an answer can come up
  to a second later was not found.
- **Fix:** more room, not a cure. A command gives up after 8 seconds instead of 9 (`d09abdb`), and the whole call is
  answered after 18 instead of 19 (`622b8f7`). The limit in the test is still 20.
- **Prevention:** `SettingsTests` holds the two seconds of room for the driver's waits. No test holds the 18 seconds.
- **Still open:** the cause. In the third soak, 2 of 20 runs still took about 0.6 seconds longer than the others.

### 108. The health check showed a failure before the log did

- **Symptom:** 1 of 20 runs failed, in
  `LogTests.A_database_that_is_missing_at_start_up_is_logged_without_its_address_or_its_words`. The health check said
  that the database had failed, and the log had no reason yet.
- **Found by:** the third soak.
- **Root cause:** a small fault of the app, and it was live. It set the state first and wrote the log entry after it.
- **Fix:** it writes the log entry first, in all three places (`StartupStoreCheck.cs`, `StoreFailureWatch.cs`,
  `StoreOutageWatch.cs`, `622b8f7`).
- **Prevention:** the test that failed, unchanged, and a comment where the state is set. The fourth soak passed 20 of
  20.

### 109. Five tests of the daily limits can fail over midnight UTC

- **Symptom:** none yet. A run that is going on at 00:00 UTC could fail in five tests of the daily limits.
- **Found by:** the senior engineer, reading the tests for more faults like 105 to 108.
- **Root cause:** a fault of the tests only. The app counts anew each day, as it should, and these tests used the real
  clock. If midnight fell between two requests, the count they expected was gone. With a clock that passes midnight on
  purpose, all five failed, and so did three tests of the daily byte budgets that were not on the list.
- **Fix:** these tests have a clock of their own that starts at a fixed time on a fixed day (`DaytimeClock.cs`, and
  `TestApi.WithEntraAt`). What they check is the same. The app itself is unchanged.
- **Prevention:** every PostgreSQL test of the whole API that starts the app in process gets this clock. Not tried: a
  run over a real midnight.

## After the move

### 110. The set-up script could have brought the old database back

- **Symptom:** none. It did not happen. If the API's web app had been deleted and put up again with the script, the app
  would have come back on Cosmos DB, with the recipes as they were before the move. And each run on the live app would
  have removed app settings that the template does not know, such as a changed daily limit, without saying so.
- **Found by:** the DevOps and provisioning agents, reading the scripts.
  Reviews of the new scripts then found five more faults before anyone used those; the worst, shown by a run against a
  local PostgreSQL, was that the app's password was changed before its role's rights were checked, so that a stop there
  would have lost the only password that worked.
- **Root cause:** two faults of the scripts, not of the app. With no web app to ask, the script took Cosmos DB for
  granted, although the old account was still there with old data. And a deployment replaces the whole list of app
  settings, while the script sent back only those it had been taught. `setup.md` named a few that would go; the script
  named none.
- **Fix:** when a Cosmos DB account is there and no API says which database it uses, the script stops and asks for
  `-Database`. It never moves a live API to the other database. It reads every app setting, sends back those that the
  template does not know, and names what it keeps and removes (`provision-azure.ps1`, `live-settings.ps1`, `main.bicep`).
- **Prevention:** `test_provision_azure.ps1` has a case for each, and compares the script's list of settings with the
  template's. Not tried: the new scripts against real Azure.

### 111. What was typed while a recipe was saving was lost

- **Symptom:** none reported. After Save, the recipe form stays open until the answer comes. With a bad connection that
  can take about a minute and a half, because the app tries three times for 30 seconds each, and longer with a new
  picture. What was typed, tagged or removed in that time was gone when the save succeeded and the form closed.
- **Found by:** noted as a follow-up of the release before the move. How it was first seen is not recorded.
- **Root cause:** a fault of the app, and it was live. The form closed after every successful save, without comparing
  what it held with what had been sent.
- **Fix:** the form compares the two. With something newer in it, it stays open and says so above the buttons ("Your recipe
  is saved, but your newest changes aren't. Press Save Changes."). The next save changes the recipe that was just saved
  (`useUnsavedChanges.ts`, `useRecipeSave.ts`). Updating the demo waits
  until the newer changes are saved too.
- **Prevention:** `typedWhileSaving.test.mjs` and `typedWhileSaving.spec.ts`. 15 of the first 16 unit tests and all 3
  browser tests failed without the fix; the 16th checks that the form still closes when nothing is newer.
- **Still open:** when a new recipe is changed during a save whose answer never comes, saving again can make a second
  copy. The message says so. A picture pasted during a save is ignored.

### 112. The newest set-up tests had run on Windows only

- **Symptom:** two checks failed on GitHub, in the run of pull request 24. It was the first run of the PostgreSQL test there.
  The other test had passed there before, without its newest cases. Nothing was live, and the app was not touched.
- **Found by:** GitHub's Linux runner, after every review and the security check had passed.
- **Root cause:** two faults of a test and one of the workflow that runs the tests. None was found in the app or in the
  set-up scripts.
  - On Linux a file whose name begins with a dot is hidden, and `Remove-Item` stops with an error there without `-Force`. The
    test removes its own made-up `.env`, in a case that was new.
  - The dotnet tool package of PowerShell 7.7.1 crashed on the Linux runner as soon as it started. The crash report points
    to the code that reads Windows' group policy. The workflow had installed that package.
  - The test looks for the text `-a` in the messages. They also show the test's folder, whose name was a fixed part with a
    hyphen at its end and then a random part. That one began with an `a` this time. So the test could fail by chance on any
    computer, and had passed on Linux before.
- **Fix:** `-Force`; Microsoft's own download of PowerShell, checked against its SHA-256; a folder name without a hyphen. What
  the tests check is unchanged.
- **Prevention:** both tests run on Linux in `setup-scripts.yml`. From now on they are also to be run in a Linux container
  before a change to the scripts or their tests is pushed. Nothing enforces that.

## Who did what: tags, pasted recipes and pictures

The change of entries 85 to 91 was made by Claude agents, each with one job, and directed by the owner. A
reviewer did not write the code it reviewed.

| Agent | Did | Found or corrected |
| --- | --- | --- |
| Tag field builder | Built the tag field on the search bar's component | Removed the old buttons |
| Tappable tags builder | Built the tags on an open recipe | Moved the dialogs out of `App.tsx` |
| Paste builder | Built the reader for recipes without headings | Corrected 86, and the paste part of 90 |
| Coordinator | Split the work, joined the parts, ran the full tests, wrote this page | Corrected 87, 88 and the tag part of 90 |
| QA | Attacked the tag field and the reader with its own recipes, and compared both with the old version | 86, 87 |
| Senior engineer | Reviewed the code of the tags and the reader | 86, and how a lone `#` and a tag with a comma are treated |
| Senior architect | Reviewed the design and the worth of the new tests | 88, 90, and a rule written twice |
| Senior UI/UX designer | Reviewed what the user sees, in a browser | The help text of the paste box, and the size of a tag to tap |
| Security reviewer | Sent hostile and damaged pictures through every way in | 89. No way for a picture to run code |
| Photo builder | Limited the pixels of a picture | Corrected 89 |

The next work, on public recipes, the sign-in fix and Recently deleted, is in
[How the agents work](HOW-THE-AGENTS-WORK.md#who-did-what-public-recipes-sign-in-and-recently-deleted).

## From Cosmos DB to PostgreSQL

The live app has run on PostgreSQL, hosted by Neon, since 20:18 on 1 January 2027. Times in this section are
local time (UTC-6). In UTC it was already 2 January, the date on the privacy page. The single faults found on the way are in the entries from 92 on.

### Why

- **The emulator kept failing, not the live database.** The tests ran against Microsoft's Linux emulator of Cosmos DB.
  It crashed, cut connections and timed out on large requests (entries 15 to 19 and 66). No fault of the live
  database was behind the move.
- **What it cost:** tests in batches on fresh emulators, a retry rule with tests of its own, a check that reports but
  cannot block, and a workflow that runs everything 20 times. In the first such round only 8 of 20 runs passed.
  In the last full run before the decision, 280 of 281 tests passed; the one that failed had failed in about half
  of that day's runs.
- **What we wanted:** tests on the real database engine. PostgreSQL's official Docker image is the engine itself, in the
  same major version as live (18).

### What else was compared

Prices and limits as read on the vendors' pages on 1 January 2027.

| Option | Why not |
| --- | --- |
| Azure SQL Database, free offer | No password needed, but about 41 hours awake a month. The app's use was estimated at 25 to 106 |
| PostgreSQL or MySQL on Azure | Free for 12 months and for new customers only, then about $14 a month plus storage |
| SQLite on the API's own disk | That disk is network storage, where SQLite's authors warn of damaged files, and the free hosting plan has no backup |
| Supabase, free | Pauses after a week without use, and has no backups |
| MongoDB Atlas or Azure DocumentDB, free | A password too; Atlas pauses after 30 days without use, and DocumentDB has no backup |
| Cosmos DB, with Microsoft's new emulator in the tests | The least work, and the fallback. Still an emulator, with an open report of lost requests |

### What was chosen, and its limits

Neon's Free plan: $0, no card, and it stops at a limit instead of billing. In return:

- **Monthly limits:** 100 compute-hours, 5 GB of traffic, 1 GB of storage. At the compute or traffic limit the database stops
  until the next month. So the app has [daily limits of its own](DATABASE.md#limits-for-neons-free-plan), and nothing
  asks a healthy database on a timer, because each question keeps it awake.
- **A stored password,** where Cosmos DB needed none. The app's role can only read, add, change and delete rows of one table.
- **6 hours of history** instead of 7 days. So the app makes [encrypted backups of its own](DATABASE.md#backups).
- **Another company,** outside Azure. The privacy page and the terms had to say so before any data went there.

### How the move was made safe

1. **Both databases in one app.** PostgreSQL was added beside Cosmos DB, behind the same interfaces and the same contract tests.
   One setting chooses, and the API stops instead of falling back to the other database.
2. **A trial on Neon with made-up recipes:** every store, a backup and its restore, falling asleep and waking up, a wrong
   password, cut connections. It passed and removed what it had made. The first request after a sleep took about 1.6 seconds.
3. **A trial copy of the real data,** into a throwaway PostgreSQL in memory: 75 of 75 documents the same. Nothing
   real went to Neon at that point.
4. **The move itself:** publish the new privacy page, stop the site, copy, compare every document, switch only after
   "No differences."
5. **A way back at every step,** written down before the start. Two reviewers, for security and for engineering, had
   accepted the runbook.

### The evening

| Time | What happened |
| --- | --- |
| 17:53 to 19:55 | Four rounds of the 20-run check, with fixes, reviews and approvals in between |
| 18:58 | Trial copy: 75 documents, no differences |
| 19:56 | The owner gave the word for the move |
| 20:01 | Pull request 23 merged, with every check green and no open CodeQL alert |
| 20:10 | API and web app live, still on Cosmos DB. The site was stopped |
| 20:15 | Confirmed twice that it no longer answered |
| 20:16 | 75 documents copied and 75 compared: all the same |
| 20:18 | Live on PostgreSQL, healthy, with its first backup made |

The site was down for about 8 minutes. The plan had said 15 to 20.

### The 20-run rule

The plan said that the PostgreSQL tests had to pass 20 times out of 20 on GitHub before any real data moved. **The agents
set that rule, not the owner.** It was copied from the check that had been made for the emulator.

| Round | Actions run | Passed | What failed |
| --- | --- | --- | --- |
| 1 | 53219192670 | 19 of 20 | A backup test that let the backup finish before its stop arrived |
| 2 | 53226017702 | 0 of 20 | Backup tests whose clock said noon today. On Linux, before 11:00 UTC, a backup still being written then looked old and was removed. One run also took 20.04 seconds where the limit is 20 |
| 3 | 53228857964 | 19 of 20 | The health check showed a failure just before its reason was in the log |
| 4 | 53231650391 | 20 of 20 | Nothing |

- **What it found:** mostly faults in the tests. In the app it found two small things: the order of a log entry, and too little
  room before a time limit. Nothing it found would have lost a recipe.
- **What it cost:** the evening. Each fix meant new reviews, another approval by the owner and a new round.
- **What was wrong:** the owner was not told at the start that the agents had set the rule, what it could cost, and that they could
  waive it. They had to ask.

### What stays of Cosmos DB

- **The old database** is kept until 1 February 2027, the day the privacy page names. Deleting it needs the owner's own yes.
- **The code, the template and the tests** stay. CI still builds the Cosmos DB tests but does not run them; the repository variable
  `RUN_COSMOS_TESTS` brings them back.
- **Going back** is described in [setup](setup.md#go-back-to-cosmos-db). Recipes saved since the move have to be copied back
  first, into a new, empty container: the copy tool refuses one that holds data. The tool was tested in both directions with
  made-up data. Going back was never rehearsed on the live app.

### What we would do differently

- **Say whose rule it is.** A gate that the agents add is presented as theirs, with its cost and the choice to waive it.
- **Run a repeated check early,** while the code is being written, not on the evening of the move.
- **Keep the date out of tests from the start.** A test clock starts on a fixed day. Tests of the daily limits could
  still fail across midnight UTC until after the move; that is fixed now ([109](#109-five-tests-of-the-daily-limits-can-fail-over-midnight-utc)).
- **Run everything on Linux early and often.** The first run of the pull request on GitHub failed two tests, and round 2
  failed on a fault that Windows does not show.
- **Look for the whole kind.** Only after round 3 did three agents search all tests for the same kinds of fault. That
  search belonged after round 1.

## Who did what: the move to PostgreSQL

Claude agents did the work, each with one job, and the owner directed it. Nobody gave the final approval for code they had
written. Several agents had the same role at different times; they share a row here.

| Agent | Did | How | Found or corrected |
| --- | --- | --- | --- |
| Researchers | Compared the databases and read Neon's terms | Read the vendors' own pages | The limits and prices above. One data-processing document could not be read, and they said so |
| Database engineer | Challenged the plan; built the base and the first stores; prepared and practised the Neon trial; searched the store tests | Races with two real connections; broke the code on purpose to see the tests fail | In the plan, expired rows would have blocked new ones; in the code, a thread stall on a silent network; a refused save read the whole recipe. **Wrong guess:** it gave missing threads as the probable cause of the late answers, and said it was not proven. 8 further tries, 4 with and 4 without them, showed no difference. The cause is still not known |
| Store and settings builders | Wrote the stores for sharing, public and deleted recipes, and the setting that chooses the database | The existing contract tests, unchanged, on real PostgreSQL | A lookup of a link without an owner failed instead of finding nothing |
| Copy tool builder | Built the tool that copies and compares, both ways | 91 tests against real PostgreSQL and an imitated Cosmos DB | Going back needs a new, empty container, which the plan had missed |
| Backup engineer | Built the backups and the restore tool | Made-up data, deliberate faults, simulated days | Fixed what the security engineer had found in the backups. One failing test was its own wrong arithmetic |
| Whole-app tester | Tested the API on PostgreSQL | Real requests, a proxy that cuts or silences the network, a full disk, an idle app | Database errors were logged whole; a question every 5 minutes would have kept Neon awake |
| Performance | Kept the app inside the free plan; checked the Neon project | Counted the bytes read; left an app idle for 330 seconds | 0 statements while idle. Neon could grow to 8 times the smallest size, which would use up the compute-hours faster; now fixed at the smallest. **Its first limits had gaps,** which the security engineer found. Its visit to the console probably woke the databases |
| DevOps | Wrote the CI job, the 20-run workflow, the backup alert, the guides and the move runbook | Linux containers; followed the restore guide word for word; 23 cases with stand-ins for Azure | Deleting one user by the old guide left 6 records behind. **Its first runbook** could have lost a recipe on the way back; the reviews corrected it |
| Senior engineer | Reviewed the stores, each release, the set-up script and the runbook | Read the code, broke it in 16 ways, measured 60 test runs | A delete across all users would have passed every test (the code was right, the test was missing); a bad setting could have blocked the way back. **Missed:** it approved the release whose tests then failed 20 of 20 |
| Security engineer | Reviewed the plan, the limits, the backups, the set-up script and the runbook | Attacked copies on its own computer with made-up data | One account could shut out everybody; a cut-off backup counted as good and pushed out real ones; a new deployment could have gone back to the old database without a word. Corrected before the move; what is left of the first is a [known risk](DATABASE.md#limits-for-neons-free-plan) |
| Rules reviewer | Checked each change against the owner's standing rules | Read the exact staged change and the logs | Claims that went further than their proof: in commit messages, in comments, and the thread explanation. No weakened test. **Missed:** the clock fault of round 2 |
| DevSecOps commit gate | Decided on each of the five commits | Scanned for secrets, ran tests of its own, approved one exact tree | Accepted all five. It noted that a stopped restore can hang now and then; the cause was not found |
| UI/UX designer | Reviewed the wording and look of the privacy page and the terms | Read the text, looked at 16 pictures in phone and desktop width | The draft contradicted itself about where the data is, and about 30 days |
| Coordinator | Split the work, joined the parts, corrected the last test faults, made the move, kept the record | Ran the joined tests, then the runbook step by step | The log order and the last time limit. **At fault:** told the owner too late that the agents, not the owner, had set the 20-run rule |

**The owner** asked for the move, agreed to Neon and chose the project there. They decided that the Cosmos DB tests are set aside and not
deleted, and that the way back stays. They approved the text of the privacy page, entered the secrets themselves, started the
security check of each commit, and gave the word for the trial copy and the move. They also asked the two
questions that mattered most: why tests depend on the time, and why there have to be 20 runs.

What to take from it:

- **Attack the limits, not only the features.** The security engineer needed three rounds on the daily limits, and each
  round found something.
- **An approval is not a proof.** The senior engineer and the commit gate approved the release that failed 20 of 20 in
  round 2, and the rules reviewer objected only to its wording. The tests had passed on Windows, where that fault does not show.
- **A cause that is not proven is called that.** The late answers are covered by more room before the limit, and the
  commit says that the cause is not known.

## Who did what: after the move

The fixes of entries 109 to 111, the set-up scripts for PostgreSQL and these docs were made on the same evening, again with
one job for each agent. New roles are marked. The reviewers did not write what they reviewed.

| Agent | Did | How | Found or corrected |
| --- | --- | --- | --- |
| Form engineer (new) | Fixed the text lost during a save | 16 tests with the real app first, 15 of them failing; then the fix, and the browser tests | Chose to keep the form open instead of locking its fields, because a save can take long and a locked field loses the cursor |
| Provisioning engineer (new) | Made the set-up scripts work for PostgreSQL: look up what is there, create what is missing, keep every setting | Stand-ins for Azure and Neon, and a real PostgreSQL in a container; broke the SQL part in three ways | A new web app would have come back on the old database, and unknown settings were removed without a word. **Its first version** had five faults, which the two reviews found |
| Senior technical writer (new) | Read all the docs as the owner would. The owner made this approval a condition for publishing them | Read each guide in order, compared messages and time limits with the code, and checked the links between the pages. Carried out none of the guides, and opened no outside page | One step would have thrown the new database password away before it was needed; "ask" without saying whom; no way from the top of this page to these tables. **Missed at first:** the tear-down guide had no warning that it is final |
| Senior front-end engineer (new) | Reviewed the form fix | Repeated the cases in a copy; took single lines out to see whether a test failed | Text in the "Paste a recipe" box was still lost, and the new message led straight to it. Two lines had no test |
| Performance | Gave the tests of the daily limits a clock of their own | A clock that passes midnight on purpose | The five known tests failed with it, and three that nobody had listed. **At fault:** one of its changes made a check of the waiting time pass always; the rules reviewer saw it |
| DevOps | Brought the guides up to date; wrote entry 110 | Checked what it changed against the code and the scripts | If the Cosmos DB account were deleted and not only its database, the script would make no new one for an app on PostgreSQL |
| Database engineer | Wrote entries 92 to 109; advised on the old database | Git history, test logs, Microsoft's pages | Azure has no pause for Cosmos DB that it could find |
| Security engineer | Wrote [NEON-SETUP.md](NEON-SETUP.md); reviewed the set-up scripts | Tried the SQL and the faults in a throwaway container | A new password was set before the role's rights were checked, so a wrong right could have left the app without its database |
| Senior engineer | Wrote the story of the move; reviewed the guides, the clock and the scripts | Read the code and ran the script tests again | Going back to Cosmos DB had no rule for a comparison that cannot run. A setting that holds a date would have been changed while the script said "kept" |
| UI/UX designer | Reviewed the form's new messages | 20 pictures on phone and desktop width, and measured contrast | Messages half as long. "Delete the older one" could not be followed, because the cards show no date |
| Rules reviewer | Checked the docs, then the whole change, against the owner's standing rules | Read the change and its evidence | Four statements in this page that went further than their proof, and two tests that the fixes had made looser. Both are strict again |
| DevSecOps reviewer | Checked, at the owner's question, whether a file can switch off the secret scan | Tried each way in a throwaway repository | The scan was on, and its rules were never loosened. But a small added file (`.gitleaksignore`) could have hidden a finding, and no check would have said so. The scan now refuses that file, and reads the files as they are as well as the history. Still only seen in a review: a change to the scan's own settings or workflow, or a comment that exempts a line |
| Coordinator | Split the work, joined it, wrote entries 111 and 112 and this table | Checked reports against the code and the logs | **At fault:** gave two agents folders in which the app's own guard did not let them write, which cost about 20 minutes; did not run the newest set-up tests on Linux before the security check, and then described that wrongly in these docs ([112](#112-the-newest-set-up-tests-had-run-on-windows-only)), which cost the owner two more security checks |

**The owner** asked for all of it: the older bug, the tests that depend on the time, scripts that look things up by
themselves, and docs that say who did what. They asked for the technical writer and made that approval a condition, looked
at their own account after the move, and chose what the seniors recommend for the old database.

## What caught what

| Gate | Caught |
| --- | --- |
| CodeQL | 4, 93 |
| CI failures and kept logs | 16, 18, 21, 22, 64, 66, 72, 73, 102, 104 |
| Manual 20-run soak | 19, 105-108 |
| Local runs | 17, 20, 33, 65, 74, 75, 77, 100, and the port in 104 |
| Dependabot | 23 |
| Azure deployment and sign-in errors | 24, 25, 27 |
| Infrastructure what-if | 14 |
| The owner | 30, 85 |
| Senior reviews of the released code | 35-48, 57-61, 67-71, 78-84, 89, 92, 109, and the later parts of 10 and 12 |
| Reviews of a change before release | 49, 51, 76, 86-88, 90, 94, 95, 97-99, 101, and the faults in the first fixes of 12, 37, 38, 40, 43, 45, 52, 53 and 92 |
| A test run on the combined change | 33, 50, 62, 63, 91 |
| The plan for the move | 96 |
| Reading the set-up scripts before the next run | 110 |
| Looking into another failure | 103 |
| GitHub's Linux runner, in the run of a pull request | 112 |

The commits for entries 1-3, 5, 6, 8-13, 15, 26, 28, 29, 31, 32 and 34 do not record how each
problem was first found. How entry 111 was first seen is not recorded either.

## Rules we follow now

- Identity comes only from a verified token that carries the API scope. Dev bypasses need
  several independent conditions.
- No silent catch: each one states its reason. ESLint and an architecture test enforce it, and
  CodeQL runs on every code change.
- Anything from a request is sanitised before it is logged.
- Every edit and delete is conditional (`If-Match`, 412). Every create and import is idempotent
  (`Idempotency-Key`).
- Store throttling becomes 429 with `Retry-After`, and outages become 503 without it; clients
  retry with capped backoff, and only what is safe to repeat.
- Per-user storage, text, batch size and numbers are bounded at the API boundary.
- Tests are the specification. Only the owner can approve weakening a test or moving it out of
  the blocking checks, and flakiness is measured with a soak before anyone asks.
- A new test is seen to fail without its fix. Layout is tested in a browser, not by repeating the CSS.
- A message says that nothing changed only when the app knows it: an earlier attempt may have worked.
- A rule that leaves text out is tested with the real text most like it, which must stay.
- A free plan's limit is guarded in its own unit: bytes are counted as bytes, not as requests.
- Stored data is read by older and newer code, so a change to it follows
  [the guide](DATABASE.md#changing-stored-data).
- The API gives up on the database before the web app gives up on the API.
- Whatever waits for a window the page cannot see offers a way out.
- A test that fails now and then may have found a fault in the code: look there before blaming the test.
- Work done in parts is tested together before it is committed.
- The site loads its own fonts, scripts and styles. The owner is told before a third-party tool, package or
  service is used.
- Test logs are kept until they are no longer needed.
- Every workflow started by a push or pull request has path filters, except the secret scan:
  documentation deploys nothing and runs no build.
- `.gitattributes` decides line endings.
- Anything billed is opt-in. One-way and destructive infrastructure changes are warned about and
  locked.
- Run a what-if before redeploying infrastructure over live resources.
- What is never refused, such as a delete, reads next to nothing from the database.
- A setting for one database never stops the app on the other.
- A time limit covers the whole call, not each step, and keeps seconds to spare. Exceptions are named in the code.
- A failure is logged before it is shown.
- What others can see ends first, and the slow erasing comes after it.
- Settings that a script sends again are read right before it sends them.
- A test uses one clock for everything, and passes at any hour. Tests that depend on time or files also run on Linux.
- After a fix, the fix is attacked too, not only the fault.
- When a cause is not known, the entry says so, and more room is not called a fix.
