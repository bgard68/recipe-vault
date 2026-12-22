# Lessons learned

[Back to the main README](../README.md)

What went wrong while building RecipeVault (December 2026), how each problem was found, what
caused it, how it was fixed, and what stops it coming back. Every entry names the commit that
fixed it and the code, test or gate that now guards it, so each claim can be checked.

Where the history does not record how a problem was found, the entry says so rather than
guessing.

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
- **Prevention:** the `apiWakeup`, `useSession` and `authEntra` tests. `keep-warm.yml` is scheduled to ping the API every 15
  minutes (re-enabled 21 December 2026, mainly as an outage alert), but GitHub's best-effort
  schedule has run it hours apart, longer than F1's idle unload, so it does not prevent cold
  starts (see
  [setup](setup.md#the-workflows)).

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
- **Root cause:** tokens are kept only in memory, which does not survive a full-page redirect.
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

## What caught what

| Gate | Caught |
| --- | --- |
| CodeQL | 4 |
| CI failures and kept logs | 16, 18, 21, 22 |
| Manual 20-run soak | 19 |
| Local runs | 17, 20, 33 |
| Dependabot | 23 |
| Azure deployment and sign-in errors | 24, 25, 27 |
| Infrastructure what-if | 14 |
| The owner | 30 |

The commits for entries 1-3, 5, 6, 8-13, 15, 26, 28, 29, 31, 32 and 34 do not record how each
problem was found.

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
- Test logs are kept until they are no longer needed.
- Every workflow started by a push or pull request has path filters, except the secret scan:
  documentation deploys nothing and runs no build.
- `.gitattributes` decides line endings.
- Anything billed is opt-in. One-way and destructive infrastructure changes are warned about and
  locked.
- Run a what-if before redeploying infrastructure over live resources.
