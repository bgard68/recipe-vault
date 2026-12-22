# Database

[Back to the main README](../README.md)

RecipeVault stores its data in **Azure Cosmos DB for NoSQL**. Locally, with no Cosmos DB endpoint
set, the API uses a JSON file instead. Both stores sit behind the same repository interface and
pass the same contract tests. For why Cosmos DB was chosen, see
[ARCHITECTURE.md](ARCHITECTURE.md#why-this-stack).

## At a glance

| Item | Value | Where |
| --- | --- | --- |
| Account | Cosmos DB for NoSQL, free tier, keys disabled (`disableLocalAuth: true`) | `infra/main.bicep` |
| Throughput cap | 1,000 RU/s across the whole account (`totalThroughputLimit`), the free tier's allowance | `infra/main.bicep` |
| Database | `RecipeVaultDb`, 400 RU/s shared throughput | `infra/main.bicep`, `CosmosOptions.cs` |
| Container | `Recipes` | same |
| Partition key | `/userId` (one logical partition per user) | `infra/main.bicep` |
| Consistency | Session | `infra/main.bicep` |
| Backup | Continuous, 7-day point-in-time restore | `infra/main.bicep` |
| Delete protection | `CanNotDelete` lock on the account | `infra/main.bicep` |
| Access | Cosmos DB RBAC (Built-in Data Contributor) for the API's managed identity | `infra/main.bicep` |
| Client | Cosmos .NET SDK, no ORM | `server/src/RecipeVault.Infrastructure/Cosmos` |

## One container, three kinds of document

Everything a user owns lives in one logical partition, keyed by their user id. That keeps every
read and write for a user inside one partition, and lets an import or a restore be one
transactional batch.

```mermaid
erDiagram
    USER ||--o{ RECIPE : owns
    USER ||--o| SAMPLES_MARKER : "has at most one"
    USER ||--o{ IDEMPOTENCY_RECORD : "has, for 24 hours"
    RECIPE ||--o{ INGREDIENT : contains

    RECIPE {
        string id PK
        string userId "partition key"
        string title
        string category
        int rating
        bool favorite
        string updatedAt
    }
    INGREDIENT {
        string id
        string amount
        string unit
        string item
    }
    SAMPLES_MARKER {
        string id "samples-marker"
        string userId "partition key"
        string docType "samples-marker"
        string seededAt
    }
    IDEMPOTENCY_RECORD {
        string id "idem- + SHA-256"
        string userId "partition key"
        string docType "idempotency"
        int ttl "86400"
        string status "pending or completed"
    }
```

A recipe has no `docType`; the other two kinds do. Recipe queries filter on
`NOT IS_DEFINED(c.docType)`, so markers and idempotency records never show up as recipes.

### Recipe

Defined in `server/src/RecipeVault.Domain/Recipes/Recipe.cs`; rules in `RecipeRules.cs` and
`RecipeBuilder.cs`. Stored as camelCase JSON, with null fields left out.

| Field | Type | Required | Rules |
| --- | --- | --- | --- |
| `id` | string | server-set | A new GUID; a keyed create derives it from the idempotency key; samples use `seed-...` ids |
| `userId` | string | server-set | The signed-in user. Partition key |
| `title` | string | **yes** | Trimmed, up to 200 characters |
| `description` | string | no | Up to 2,000 characters |
| `category` | string | no | Breakfast, Lunch, Dinner, Dessert, Snack, Drink, Baking or Side; anything else keeps the current value, or `Dinner` |
| `difficulty` | string | no | Easy, Medium or Hard; anything else keeps the current value, or `Medium` |
| `prepTime` | int | no | Minutes, 0-1,440, default 10 |
| `cookTime` | int | no | Minutes, 0-2,880, default 20 |
| `servings` | int | no | 1-100, default 4 |
| `rating` | int | no | 0-5, default 0 |
| `favorite` | bool | no | Default `false` |
| `tags` | string[] | no | Trimmed, lower-cased, duplicates dropped; up to 50 characters each; only the first 12 are kept |
| `ingredients` | Ingredient[] | no | Up to 200; a line with no item is dropped |
| `steps` | string[] | no | Up to 100, each up to 2,000 characters; blanks dropped |
| `notes` | string | no | Up to 102,400 characters |
| `imageUrl`, `sourceUrl` | string | no | Absolute `https` only, up to 2,048 characters, both as sent and as stored (percent-encoding can make a link longer); blank clears the link. An `http` or over-long link saved before these rules is kept while it is resent unchanged, and an `http` link still displays. Duplicate and import save new recipes, so the web app leaves an `http` link out of the copy and says how many it left out |
| `createdAt`, `updatedAt` | string | server-set | ISO-8601 UTC with milliseconds |

**Ingredient:** `id`, `amount`, `unit`, `item`; only `item` is required, each up to 300
characters.

Numbers are rounded and clamped into range rather than rejected. `NaN` and `Infinity` count as
missing. Text lengths are counted after trimming. Limits apply only to the fields a request
sends, so a partial update is not refused for a field it did not touch.

### Samples marker

`{ id: "samples-marker", userId, docType: "samples-marker", seededAt }` — written in the same
transactional batch as a new account's sample recipes, so seeding happens once, and a retry
after a timeout can tell it already happened.

### Idempotency record

`{ id: "idem-<sha256>", userId, docType: "idempotency", ttl: 86400, operation, requestHash,
status, createdAt, updatedAt, responseStatus?, recipeIds? }`

- The id is a SHA-256 of the user, the operation and the client's key; **the raw key is never
  stored**.
- `status` is `pending` while the request runs and `completed` after. It stays `pending` if the
  store could not take that last write after the recipes were saved. A `pending` record older
  than 60 seconds is treated as abandoned.
- `ttl` of 86,400 seconds makes Cosmos DB delete the record after 24 hours. The container has
  `defaultTtl: -1`, which turns expiry on without expiring anything else.

See [ARCHITECTURE.md](ARCHITECTURE.md#idempotency) for how the records are used.

### Reserved ids

`samples-marker` and anything starting with `idem-` are refused on every recipe route, so a
user cannot read, overwrite or delete them as recipes.

## Versions and conflicts

The version of a recipe is Cosmos DB's `_etag`. The API returns it as the `ETag` header (and in
an `etags` map on lists). Edits and deletes send it back as `If-Match`; Cosmos DB refuses the
write if the recipe changed, and the API answers 412. Imports, restores and sample seeding are
`TransactionalBatch` calls inside one partition, so they save all or nothing.

## Indexing

Consistent and automatic, with only the paths the API's queries filter or sort on included:
`/userId/?`, `/docType/?` and `/updatedAt/?`, plus `id`, which Cosmos always indexes (it refuses
a policy that lists a system property). Everything else (`/*`) is excluded, so
the long text fields (`steps`, `notes`, `ingredients`) cost nothing to index on every write.

The policy is one file, [`infra/cosmos-indexing-policy.json`](../infra/cosmos-indexing-policy.json):
`infra/main.bicep` deploys it, and the Cosmos DB emulator tests create their container from it.
`CosmosIndexingPolicyTests` (unit tests, no emulator) fails if a query in
`server/src/RecipeVault.Infrastructure/Cosmos` filters or sorts on a path the policy leaves out
(an `ORDER BY` on a path that is not indexed fails, and a filter on one cannot use the index),
so a new query on a new field needs its path added to the policy first.

This narrower policy is live as of 21 December 2026. It was applied to the existing container with
`az cosmosdb sql container update --idx`, not by redeploying the template.

The paged list (`GET /api/recipes?limit=`) and "delete all my data" (`DELETE /api/me/data`) use
only these paths too. The paged list runs the unpaged list's query (`userId`, no `docType`,
`ORDER BY updatedAt DESC`) with the SDK's continuation token (asked for at most 1 KB; measured
under 200 characters on the emulator), and applies the
search, category and favourite filters in memory, as the unpaged list does, because those fields
are not indexed. Without filters a page reads exactly the recipes it returns; with filters it
reads at least 50 documents a round trip and at most 5 round trips per page, so a search that
matches little returns a short or empty page that still has a next one. Delete-all reads the ids
(`SELECT VALUE c.id`, filtered on `userId` and `docType`) and deletes each by point delete.

**Changing the policy re-indexes the container.** Cosmos DB does this online and in the
background, using the provisioned throughput at a lower priority than reads and writes. A path
being added is used by queries only once the re-index is complete; until then they perform as they
did before. A path being removed stops being used at once, and a query on it does a full scan.
*From [Microsoft's documentation](https://learn.microsoft.com/en-us/azure/cosmos-db/index-policy)
(checked 21 December 2026), not tested here.*

## Limits

| Limit | Value | Response | Where |
| --- | --- | --- | --- |
| Recipes per user | 1,000 | 422 | `RecipeLimit.cs` |
| Recipes per import request | 100; extra entries are ignored (the web app splits a bigger backup into several requests) | — | `RecipeDrafts.cs` |
| One batch (import or restore) | 1,800,000 bytes serialised, under Cosmos DB's 2 MB batch limit | 413 | `RecipeBatchLimit.cs` |
| One updated recipe | 1,800,000 bytes serialised, under Cosmos DB's 2 MB item limit | 413 | `RecipeBatchLimit.cs` |
| Request body | 64 KiB to create, 1 MiB to update (so a large imported recipe can still be edited), 1 MiB per import, 1 KiB per restore | 413 | `RecipeEndpoints.cs` |
| Recipe lists running at once, per user | 4 (`RateLimiting:UserConcurrentLists`) | 429 | `RateLimitingSetup.cs` |
| Recipe updates running at once, per user | 16 (`RateLimiting:UserConcurrentUpdates`) | 429 | `RateLimitingSetup.cs` |
| Update retries on a write conflict | 3, then 409 | 409 | `RecipeService.cs` |

The per-user cap is checked by counting and then writing, without a transaction, so two writes
racing at the cap can both pass. It bounds storage; it is not an exact quota.

## Throttling and failures

The SDK retries a throttled request (429) once, waiting at most 5 seconds, then the API returns
429 with `Retry-After`. Timeouts and outages return 503. The web app retries those with capped,
jittered backoff. See [ARCHITECTURE.md](ARCHITECTURE.md#failures-and-retries).

## Seed data

Every account gets the sample recipes in `server/src/RecipeVault.Infrastructure/Samples/
sample-recipes.json` the first time it signs in. Users can restore missing samples or reset them
from the app. The web app's copy in `src/data/seedRecipes.ts` must match; a test enforces it.

## Local JSON file store

Used when `Cosmos:Endpoint` is blank (local development and the end-to-end tests). Never on
Azure: on App Service (`WEBSITE_SITE_NAME` set) a blank `Cosmos:Endpoint` stops the API at
start-up with a message naming the setting.

| File | Holds |
| --- | --- |
| `<content root>/.data/recipes.json` (or `LocalStore:FilePath`) | One JSON array of every user's recipes |
| `<file>.samples.json` | The user ids whose samples were seeded |
| `<file>.idempotency.json` | Idempotency records; those older than 24 hours are pruned on write |

- Every write goes to `<file>.tmp` first and then replaces the file, so a crash never leaves
  half a file.
- A lock per file serialises each read-modify-write.
- A recipe's version is a SHA-256 of its stored JSON.
- A file that cannot be read is an error; it is never reset, so data is not overwritten.

## Recovery

- **Restore to a point in time:** continuous backup restores the account to any moment in the
  last 7 days, into a new account. See Microsoft's docs for
  [Cosmos DB point-in-time restore](https://learn.microsoft.com/azure/cosmos-db/restore-account-continuous-backup).
  Step by step, with cost and how to point the API back: [RESTORE.md](RESTORE.md).
- **Accidental delete:** the `cosmos-cannot-delete` lock stops the account, database or container
  being deleted until the lock is removed. See [setup](setup.md#tear-down).
- **One user's data:** every document a user owns has their `userId`, so one user's data can be
  found, exported or removed with a single-partition query.
- **Delete all my data:** `DELETE /api/me/data` (with `X-Confirm-Delete-All:
  delete-all-my-recipes`) deletes every recipe and idempotency record in the signed-in user's
  partition, one point delete at a time (Cosmos DB's delete-by-partition-key is a preview
  feature and is not used); a document already gone (404) is skipped, not counted and not an
  error. The samples marker stays,
  so the samples do not come back. It is not atomic: a throttled delete stops it with a 429, and
  calling it again finishes the job. The local file store does the same in one write per file.
  There is no undo, except a point-in-time restore of the whole account.
