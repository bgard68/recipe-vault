# Database

[Back to the main README](../README.md)

The live app stores its data in **PostgreSQL**, hosted on Neon ([how to set it up](NEON-SETUP.md)). Until 1 January 2027 it was in **Azure Cosmos DB for
NoSQL**, which the API can still use. Locally, with neither set, the API uses a
JSON file instead. All three stores sit behind the same repository interface and were written to the same contract tests; the
Cosmos DB ones are [set aside](TESTING.md) for now. The setting `Database:Provider` chooses
([how](setup.md#choose-the-database)). For why Cosmos DB was chosen, see
[ARCHITECTURE.md](ARCHITECTURE.md#why-this-stack).

The table below and most of this page describe the documents as Cosmos DB holds them. [PostgreSQL](#postgresql) holds the
same documents, and that section says what is different there.

## At a glance

| Item | Value | Where |
| --- | --- | --- |
| Account | Cosmos DB for NoSQL, free tier, keys disabled (`disableLocalAuth: true`) | `infra/main.bicep` |
| Throughput cap | 1,000 RU/s across the whole account (`totalThroughputLimit`), the free tier's allowance | `infra/main.bicep` |
| Database | `RecipeVaultDb`, 400 RU/s shared throughput | `infra/main.bicep`, `CosmosOptions.cs` |
| Container | `Recipes` | same |
| Partition key | `/userId` (one logical partition per user, a small one per shared link, and one for the public recipes) | `infra/main.bicep` |
| Consistency | Session | `infra/main.bicep` |
| Backup | Continuous, 7-day point-in-time restore | `infra/main.bicep` |
| Delete protection | `CanNotDelete` lock on the account | `infra/main.bicep` |
| Access | Cosmos DB RBAC (Built-in Data Contributor) for the API's managed identity | `infra/main.bicep` |
| Client | Cosmos .NET SDK, no ORM | `server/src/RecipeVault.Infrastructure/Cosmos` |

## One container, fourteen kinds of document

What a user owns lives in one logical partition, keyed by their user id. That lets an import or a
restore be one transactional batch. The exceptions are the [lookup of a shared link](#share-lookup),
which has a partition of its own, because whoever opens the link has no user id to look under, and the
[public recipes](#public-recipe), which are together in one with the [links](#links-to-the-apps-recipes).

```mermaid
erDiagram
    USER ||--o{ RECIPE : owns
    USER ||--o| SAMPLES_MARKER : "has at most one"
    USER ||--o{ IDEMPOTENCY_RECORD : "has, for 24 hours"
    USER ||--o{ USER_DOCUMENT : "has at most one of each kind"
    USER ||--o{ DELETED_RECIPE : "can restore, for 30 days"
    DELETED_RECIPE ||--|| DELETED_BODY : "has"
    DELETED_RECIPE ||--o| DELETED_PHOTO : "has at most one"
    DELETED_RECIPE ||--o| DELETED_MARKER : "becomes, for 24 hours, when restored"
    RECIPE ||--o{ INGREDIENT : contains
    RECIPE ||--o| PHOTO : "has at most one"
    RECIPE ||--o| SHARE_RECORD : "has while shared"
    SHARE_RECORD ||--o| SHARE_LOOKUP : "names by hash"
    RECIPE ||--o| PUBLICATION : "has while public"
    PUBLICATION ||--o| PUBLICATION_PHOTO : "has if included"
    BUILTIN_LINKS |o--o{ RECIPE : "says which stand for the app's"

    RECIPE {
        string id PK
        string userId "partition key"
        string title
        string category
        int rating
        bool favorite
        string updatedAt
        string photo "names the picture"
    }
    PHOTO {
        string id "photo- + SHA-256 of the recipe id"
        string userId "partition key"
        string docType "photo"
        string recipeId
        string hash "the recipe's photo"
        string data "the JPEG in base64"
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
    USER_DOCUMENT {
        string id "userdoc-meal-plan or userdoc-shopping-list"
        string userId "partition key"
        string docType "user-document"
        object content "the whole plan or list"
    }
    DELETED_RECIPE {
        string id "deleted- + SHA-256 of the recipe id and its ETag"
        string userId "partition key"
        string docType "deleted-recipe"
        string recipeId
        string title
        string deletedAt
        int bytes "of the recipe and its picture"
        string photoHash "only with a picture"
        int ttl "2592000"
    }
    DELETED_BODY {
        string id "the header's id + -body"
        string userId "partition key"
        string docType "deleted-body"
        object recipe "the recipe as it was stored"
        int ttl "2592000"
    }
    DELETED_PHOTO {
        string id "the header's id + -photo"
        string userId "partition key"
        string docType "deleted-photo"
        string hash
        string data "the JPEG in base64"
        int ttl "2592000"
    }
    DELETED_MARKER {
        string id "the header's id, in its place"
        string userId "partition key"
        string docType "deleted-restored"
        string recipeId "the id it has now"
        bool newId
        int ttl "86400"
    }
    SHARE_RECORD {
        string id "share- + SHA-256 of the recipe id"
        string userId "partition key"
        string docType "share"
        string recipeId
        string tokenHash
        string recipeCreatedAt
    }
    SHARE_LOOKUP {
        string id "share-lookup"
        string userId "partition key: share: + token hash"
        string docType "share-lookup"
        string ownerId
        string recipeId
        int ttl "3600, only while pending"
    }
    PUBLICATION {
        string id "publication- + SHA-256 of owner and recipe id"
        string userId "partition key: public:recipes"
        string docType "publication"
        string ownerId "never sent or logged"
        string recipeId
        string publicId "seed-pub- + 16 hex characters"
        bool inDemo
        bool forNewAccounts
        bool includesNotes
        string publishedAt
        object content "what the public sees"
        bool appPhoto "only when true"
    }
    PUBLICATION_PHOTO {
        string id "the publication's id + -photo"
        string userId "partition key: public:recipes"
        string docType "publication-photo"
        string hash
        string data "the JPEG in base64"
    }
    BUILTIN_LINKS {
        string id "publication-builtins"
        string userId "partition key: public:recipes"
        string docType "builtin-links"
        string ownerId "never sent or logged"
        object links "by the id of the app's recipe"
    }
```

A recipe has no `docType`; the other kinds do. Recipe queries filter on
`NOT IS_DEFINED(c.docType)`, so the other documents do not show up as recipes.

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
| `tags` | string[] | no | Trimmed, lower-cased, duplicates dropped; up to 50 characters each; only the first 12 are kept (the recipe form asks the user to remove the rest before it saves) |
| `ingredients` | Ingredient[] | no | Up to 200; a line with no item is dropped |
| `steps` | string[] | no | Up to 100, each up to 2,000 characters; blanks dropped |
| `notes` | string | no | Up to 102,400 characters |
| `imageUrl`, `sourceUrl` | string | no | Absolute `https` only, up to 2,048 characters, both as sent and as stored (percent-encoding can make a link longer); blank clears the link. An `http` or over-long link saved before these rules is kept while it is resent unchanged, and an `http` link still displays. Duplicate and import save new recipes, so the web app leaves an `http` link out of the copy and says how many it left out |
| `createdAt`, `updatedAt` | string | server-set | ISO-8601 UTC with milliseconds |
| `photo` | string | server-set | Names the user's [own picture](#photo): 16 lower-case hex characters, left out when there is none. A request body cannot set or clear it; an update keeps it |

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
  `defaultTtl: -1`, which turns expiry on only for documents with a `ttl` of their own: these records,
  the [lookup of a shared link](#share-lookup) that is not finished yet, and a
  [deleted recipe](#deleted-recipe). The other documents do not
  expire.

See [ARCHITECTURE.md](ARCHITECTURE.md#idempotency) for how the records are used.

### Meal plan and shopping list

One document of each kind per user, read and replaced whole. The ids are fixed, so of two first
saves at the same moment one wins. Rules: `KitchenRules.cs`, `MealPlanBuilder.cs` and
`ShoppingListBuilder.cs` in `server/src/RecipeVault.Domain/Kitchen`.

```json
{
  "id": "userdoc-meal-plan",
  "userId": "<user id>",
  "docType": "user-document",
  "content": {
    "entries": [
      { "id": "meal-1", "date": "2026-12-24", "recipeId": "<recipe id>", "title": "Pancakes", "servings": 4 }
    ]
  }
}
```

```json
{
  "id": "userdoc-shopping-list",
  "userId": "<user id>",
  "docType": "user-document",
  "content": {
    "items": [
      { "id": "item-1", "amount": "200", "unit": "g", "item": "flour", "checked": false, "sources": ["Pancakes"] }
    ]
  }
}
```

- `title` and `sources` are copies of recipe titles. The API does not look up `recipeId` or change
  the copies when a recipe is renamed or deleted.
- `date` is a calendar day with no time zone.
- Input that breaks a rule is refused with a 400, not corrected as a recipe's is: the document
  replaces the stored one, so dropping an entry quietly would lose part of it.

### Photo

The user's own picture of a recipe, at most one for each, in the user's partition. The picture is not in
the recipe, so a list of recipes never reads or sends one.

```json
{
  "id": "photo-<SHA-256 of the recipe id>",
  "userId": "<user id>",
  "docType": "photo",
  "recipeId": "<recipe id>",
  "hash": "0123456789abcdef",
  "data": "<the JPEG in base64>"
}
```

- `hash` is the start of the SHA-256 of the stored JPEG, and the same as the recipe's `photo`. The recipe
  decides: a picture whose `hash` it does not name is never shown.
- A picture and its recipe are written in one transactional batch, with `If-Match` on the recipe, so one
  never changes without the other. The local file store keeps the pictures in `<recipe file>.photos.json`;
  if it is stopped between the two files, the recipe names a picture that is missing, which reads as none.
- The JPEG is a cleaned copy, not the file that was sent
  ([Pictures](ARCHITECTURE.md#pictures-of-a-recipe)).
- Pictures do not count towards the 20 MB of recipes. They have a limit of their own, at most 100 of
  100,000 bytes each: about 13 MB in base64.
- Like the other document kinds, it is only deleted by the app: with its recipe, by a samples reset, and
  by "delete my data".

### Share record

One per shared recipe, in the owner's partition. It decides which link works: the one whose hash
is `tokenHash`.

```json
{
  "id": "share-<SHA-256 of the recipe id>",
  "userId": "<owner's user id>",
  "docType": "share",
  "recipeId": "<recipe id>",
  "tokenHash": "<SHA-256 of the link's token>",
  "recipeCreatedAt": "2026-12-22T10:00:00.000Z"
}
```

`recipeCreatedAt` must equal the recipe's `createdAt`. A sample recipe that is deleted and restored
gets its old id back, and this keeps an old link to it from working again.

### Share lookup

Leads from a link to its owner's record. Its partition is `share:` and the token's hash, a form
refused as a user id at sign-in.

```json
{
  "id": "share-lookup",
  "userId": "share:<SHA-256 of the link's token>",
  "docType": "share-lookup",
  "ownerId": "<owner's user id>",
  "recipeId": "<recipe id>"
}
```

A new lookup also has `"ttl": 3600` until the link is finished, so one left by a failure is deleted
by Cosmos DB after an hour. Finishing the link replaces the lookup without the `ttl`, and it then stays
until the link is turned off or replaced, the recipe is deleted, or a samples reset overwrites the recipe. Both hashes are lower-case hex. The token itself is not stored. See
[ARCHITECTURE.md](ARCHITECTURE.md#sharing-a-recipe-by-link) for the order of the writes.

### Public recipe

The site owner's [public recipes](ARCHITECTURE.md#public-recipes) are together in one partition, `public:recipes`.
A user id that starts with `public:` is refused at sign-in. Each public recipe has up to two documents there,
written and deleted in one transactional batch (`CosmosPublicationStore.cs`):

- **The content** (`docType` `publication`): the public ID, what is public, where it is shown, whether the notes
  are included, when it was published, the ID of the recipe it was made from, and its owner's user ID. The user
  ID is private: no answer and no log line has it. It decides which publications are served and which ones a
  delete ends. The document's id is `publication-` and a hash of the owner's ID and the recipe's, so a recipe
  cannot be public twice.
- **The photo** (`docType` `publication-photo`), only if it is included, with the same id and `-photo` after it. It is
  apart so that reading the list does not read the pictures.

`appPhoto` is `true` in the content document when the recipe goes out with the app's own photo, and is left out
otherwise. No picture is stored for it.

Turning the feature off deletes neither.

### Links to the app's recipes

Which of the site owner's recipes [stand for one that comes with the app](ARCHITECTURE.md#public-recipes), and which
of the app's are turned off. It is one document for the whole site, beside the public recipes, so that one write
changes several links and every reader sees all of it or nothing (`CosmosBuiltInLinkStore.cs`).

```json
{
  "id": "publication-builtins",
  "userId": "public:recipes",
  "docType": "builtin-links",
  "ownerId": "<owner's user id>",
  "links": {
    "seed-chili": {
      "recipeId": "<recipe id>",
      "hidden": false,
      "copiedPhoto": "<the recipe's photo after the app's was uploaded for it>",
      "keepBoth": ["<recipe id>"]
    }
  }
}
```

- `recipeId` is the owner's recipe. It may be gone by now: deleting a recipe does not change the links.
- `hidden` is Off. `keepBoth` names recipes of the owner with the same name that are to stay beside the app's.
- All but `hidden` are left out when there is nothing to say.
- The API does not know the recipes that only the demo has, so an ID of the right form that no recipe has is stored
  and does nothing.
- A document of another owner than the one in the setting counts as empty, and that owner's first change
  replaces it whole.
- A change is written only if the document is still the version that was read. If not, it is made again on the new
  one, up to five times in all, then it is a 503.

**What it costs,** in RU, measured on the emulator with 50 public recipes and 50 links: reading the public list
with the links 8.1, a change of links 15.0, creating the document 8.3 and reading it 1.1.

### Deleted recipe

A recipe that is deleted is kept for 30 days, in its owner's partition, so that it can be
[put back](ARCHITECTURE.md#deleted-recipes). `CosmosDeletedRecipeStore.cs` writes up to three documents, in the
one transactional batch that deletes the recipe and its picture:

- **The header** (`docType` `deleted-recipe`): the recipe's ID and title, when it was deleted, and the size of the
  other two. The list of deleted recipes, and the search for the oldest when there are too many, read only headers.
- **The body** (`docType` `deleted-body`): the recipe's document as it was stored, also the fields that this version
  of the API does not know, without what Cosmos DB adds (`_etag` and the like).
- **The picture** (`docType` `deleted-photo`), if it had one.

The ID is `deleted-` and a SHA-256 of the recipe's ID, a line break and its ETag, so the same version of a recipe
always gets the same one. The other two have that ID with `-body` or `-photo` after it. All three have a `ttl` of
2,592,000 seconds, which is 30 days. Cosmos DB counts it from the last write, so they are never changed. The API
also checks the 30 days itself, from `deletedAt`.

**A restore** is one batch too: it writes the recipe and its picture, deletes the body and the kept picture, and
replaces the header with a marker (`docType` `deleted-restored`). The marker has the ID that the recipe has now,
whether that is a new one, and no title. It stays for 24 hours, so that the same restore sent again gets the same
answer and does not make a second recipe.

**What it costs,** in request units (RU), measured on the Cosmos DB emulator and not on the real service:

| Operation | Without a picture | With a picture of 100 KB |
| --- | --- | --- |
| Delete a recipe | 23.5 (8.9 before recipes were kept) | 145.6 (58.6 before) |
| Restore it | 30.0 | 152.1 |
| Delete it forever | 15.7 | 65.6 |

Listing 100 kept recipes with 20 MB of bodies cost 6.5. The largest recipe with the largest picture (1.93 MB)
cost 1,684 to delete and 1,689 to restore.

Deleting all of them forever, and the same step in "Delete my data", is slowed down on purpose, because all users
share 400 RU a second. It takes 200 a second on average, and up to 300 when it would otherwise last over a minute, as
the web app waits 90 seconds (`CosmosDeletedRecipeEraser.cs`). On the emulator, 100 recipes with pictures took 6,355 RU
in under 40 seconds, and 100 with 20 MB together 10,705 RU in under 45 seconds. One erase runs at a time in the whole
app (`CosmosErasePace.cs`); another waits up to 15 seconds and is then told to try again with a 429.

### Reserved ids

`samples-marker` and anything starting with `idem-`, `userdoc-`, `share-`, `photo-`, `publication-` or `deleted-` are refused on every
recipe route, so a user cannot read, overwrite or delete them as recipes.

## Versions and conflicts

The version of a recipe is Cosmos DB's `_etag`. The API returns it as the `ETag` header (and in
an `etags` map on lists). Edits and deletes send it back as `If-Match`; Cosmos DB refuses the
write if the recipe changed, and the API answers 412. The meal plan and the shopping list work the
same way, but there `If-Match` is required (see
[ARCHITECTURE.md](ARCHITECTURE.md#meal-plan-and-shopping-list)). Imports, restores and sample seeding are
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

The app's Cosmos DB container has had this narrower policy since 21 December 2026. It was applied to the existing container with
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

## PostgreSQL

*Live since 1 January 2027. The code is in `server/src/RecipeVault.Infrastructure/Postgres`, and its tests run
on a real PostgreSQL 18, not on Neon.*

### One table

`Sql/schema.sql` makes one table, `recipevault.documents`. Each row is one of the documents above, under the same id:

| Column | Holds |
| --- | --- |
| `partition`, `id` | What `/userId` and `id` are in Cosmos DB; together the primary key |
| `doc_type` | The kind of document |
| `body` | The document's JSON as text, exactly as the app wrote it. Not `jsonb`, which refuses `\u0000` and loses the order of names |
| `data` | The bytes of a picture, which are then not in `body` |
| `sort_key` | What a list is sorted by: a recipe's `updatedAt` |
| `version` | The ETag, a new one at every write |
| `updated_at`, `expires_at` | When it was written, and when it ends, if it does |

Ids and dates are compared byte by byte (collation `"C"`). Every statement is a constant that names the partition, and values
are only ever parameters (`DocumentSql.cs`).

**The app's role.** `Sql/app-role.sql` makes `recipevault_app`, which may read, add, change and delete rows of that one
table. It can create, change or drop no table. Like every role it can change its own password, and where the set-up user is no
superuser, as on Neon, it can still store large objects, which reach no recipe. The user that runs the two scripts is another
one, whose password never goes on the server.

### Transactions and locks

- What has to change together is one transaction, all or nothing (`READ COMMITTED`, `PostgresDatabase.cs`).
- **Lock order:** the recipe, a deleted recipe's header, its body, pictures; several documents of one kind in the order
  of their ids (`DocumentWriter.cs`). Keep to it in new code, or two requests can block each other.
- A deadlock is tried again, at most four attempts in all. When the connection is lost, a read is tried once more, and a write
  only if its commit had not been sent. After a commit whose answer was lost, nothing is sent again: the web app's own
  retry is safe, as with Cosmos DB.
- One call gets its answer within 20 seconds (`PostgresCallLimit.cs`).
- A command that gives up blocks a thread while the driver asks the server to cancel it, on a silent network for up to 10
  seconds. So with PostgreSQL the app lets .NET start at least 32 threads at once, and other requests go on
  (`PostgresThreads.cs`).
- Connections: at most 10, closed after about a minute without use, so that the database can go to sleep
  (`PostgresConnections.cs`).

### What is different from Cosmos DB

- **Expiry.** An expired row is not read from that moment on. It is deleted in lots on the first use after a start and of
  each UTC day (`PostgresDailyPurge.cs`).
- **Paging** goes on after the last recipe seen, by `updatedAt` and id. So a recipe added or deleted meanwhile makes
  no other one appear twice or not at all.
- **A deleted recipe is never too large to keep,** because there is no 2 MB limit on a batch. The limits on one recipe and one
  import are the same as with Cosmos DB.
- **The 50 public recipes** are an exact limit: first publications take turns (`PostgresPublicationLimit.cs`).
- **Deletes are not slowed down,** because users do not share request units.

### Limits for Neon's free plan

As read on neon.com on 2027-01-01, the plan allows 100 compute-hours and 5 GB of traffic a month, and 1 GB of storage. At the compute
or traffic limit the database stops until the next month; nothing is billed. So on PostgreSQL the app
limits itself. Settings in the section `DatabaseUsage`:

| Setting | Default | What happens |
| --- | --- | --- |
| `CallerReadMegabytes` | 30 | Once one user, or one address that opens shared links, caused this much to be read in a UTC day, that caller's reads are refused with a 429. What is running at that moment can pass it, but stays below the next one |
| `CallerSaveMegabytes` | 55 | From here on that user's saves are refused too, with a 429, because each reads the recipe that it changes. It must be at least 22 above `CallerReadMegabytes` and at least 22 below `RefusePhotosMegabytes`, or the API does not start: the largest request there is, a whole account, has to fit in between |
| `SharedMegabytes` | 40 | Once all visitors together caused this much to be read in a UTC day by opening shared links, shared links are refused with a 429. It is a part of its own, which does not count for the next two. It must be at least 2 above `CallerReadMegabytes` and not above `DailyReadMegabytes`, or the API does not start |
| `RefusePhotosMegabytes` | 80 | Once this much was read from the database in a UTC day, shared links not counted, users' own pictures are refused with a 503 |
| `RefuseListsMegabytes` | 100 | The same for recipe lists, and `/api/health` says `"limited"` |
| `DailyReadMegabytes` | 120 | Everything together, shared links too: from here on shared links are refused with a 429, also when their own part is not used up. 31 such days must fit in `MonthlyReadMegabytes` (5,000), and so must 31 days of `RefuseListsMegabytes` and `SharedMegabytes` together, or the API does not start |
| `StorageMegabytes`, `StorageWarnPercent` | 1,000, 60 | The log warns when the storage is this full, checked at most once a day |
| `PublicRecipesHours` | 12 | How long the public recipes stay in memory when nobody changes them |
| `UnknownLinksHours` | 24 | How often, at most, links that nobody made can cause a read |

- Deleting recipes, **Delete My Data** and turning off shared links or publications are never refused for this. What they read counts all the
  same. Removing a photo is refused like a save, because it reads the whole recipe. `Retry-After` counts to midnight UTC.
- The count is in memory, so a restart sets it back to zero. Nothing counts the compute-hours: look at them in Neon's console.
- **Nothing asks a healthy database on a timer,** because each question keeps it awake. A request that fails sets off
  the check instead ([health](ARCHITECTURE.md#api)).
- **Known risk.** Two or more accounts together can still use up the photos and lists for everybody, and anyone may sign up for several. One account
  can too, once a day: when it is at its save limit and then deletes very many recipes, that can end the photos, and sometimes the lists, for everybody,
  because deletes are never refused. Visitors who open shared links can use up
  only their own part. [How the limits work together](ARCHITECTURE.md#daily-limits-for-reading-postgresql).

### Backups

Neon's free plan keeps 6 hours of history. So the app makes backups of its own: at most one a day, after the first use
and only when something changed, encrypted with a public key before it is written. Without `Backup__PublicKey` it makes none. They are on
the API's own disk, which is not a second place. How to set them up, check and restore one:
[RESTORE.md](RESTORE.md#restore-the-postgresql-database-from-the-apps-own-backup).
**What users deleted since the backup comes back with it** and has to be deleted again by hand.

## Limits

| Limit | Value | Response | Where |
| --- | --- | --- | --- |
| Recipes per user | 1,000 | 422 | `RecipeLimit.cs` |
| Size of a user's recipes together | 20,000,000 bytes (20 MB), counted as the JSON sent to the store, where a letter outside ASCII takes six; checked only when a save holds a recipe over 20,000 bytes, and for an update only if it makes the recipe larger | 422 | `RecipeStorageLimit.cs` |
| Size checks running at once | 1 per user, 2 for all users together; the rest wait up to 10 seconds | 429, `Retry-After: 5` | `SizeCheckQueue.cs` |
| Recipes per import request | 100; extra entries are ignored (the web app splits a bigger backup into several requests) | — | `RecipeDrafts.cs` |
| One batch (import or restore) | 1,800,000 bytes serialised, under Cosmos DB's 2 MB batch limit | 413 | `RecipeBatchLimit.cs` |
| One updated recipe | 1,800,000 bytes serialised, under Cosmos DB's 2 MB item limit | 413 | `RecipeBatchLimit.cs` |
| Request body | 64 KiB to create, 1 MiB to update (so a large imported recipe can still be edited), 1 MiB per import, 1 KiB per restore | 413 | `RecipeEndpoints.cs` |
| Own picture of a recipe | 100,000 bytes | 413 | `JpegPhoto.cs` |
| Side of a picture | 960 pixels | 400 | `JpegPhoto.cs` |
| Own pictures per user | 100; replacing one is always allowed | 422 | `RecipePhotoService.cs` |
| Deleted recipes kept per user | 100, and 20,000,000 bytes (20 MB) together with their pictures, for 30 days | none: the oldest are removed after a delete | `DeletedRecipeService.cs` |
| One deleted recipe (Cosmos DB only) | 2,000,000 bytes serialised with its picture, under Cosmos DB's 2 MB batch limit | 422 with `?undo=true`, and nothing is deleted; without it the recipe is deleted for good | `CosmosDeletedRecipeStore.cs` |
| Recipe lists running at once, per user | 4 (`RateLimiting:UserConcurrentLists`) | 429 | `RateLimitingSetup.cs` |
| Recipe updates, and meal plan and shopping list saves, running at once, per user | 16 in all (`RateLimiting:UserConcurrentUpdates`) | 429 | `RateLimitingSetup.cs` |
| Bytes sent per UTC day | per user, per address, for shared links and public recipes in total, and for the whole app ([the budgets](ARCHITECTURE.md#daily-byte-budgets)) | 429, `Retry-After` until midnight UTC | `DailyByteBudget.cs` |
| Update retries on a write conflict | 3, then 409 | 409 | `RecipeService.cs` |
| Public recipes | 50 in all, and 400,000 bytes of JSON together without their photos; each 40,000 bytes; 20 with a photo of the owner's own | 422 | `PublicationLimits.cs` |
| Public recipes for new accounts | 20, and 200,000 bytes together, because a new account is given them in one batch with the samples | 422 | `PublicationLimits.cs` |
| Links to the app's recipes | 100, and as many changes in one request; 20 `keepBoth` each | 400 | `BuiltInLinkRules.cs` |
| Request body to change links, or where a recipe is public | 64 KiB, 1 KiB | 413 | `BuiltInLinkEndpoints.cs`, `PublicationEndpoints.cs` |
| Meal plan | 200 entries; title 200 characters; servings a whole number 1-100; a real `YYYY-MM-DD` day | 400 | `KitchenRules.cs`, `MealPlanBuilder.cs` |
| Shopping list | 300 items; item, amount and unit 300 characters each; up to 10 recipe titles of 200 characters per item | 400 | `KitchenRules.cs`, `ShoppingListBuilder.cs` |
| Entry, item and planned recipe ids | 1-100 letters, digits, `-` or `_`; entry and item ids unique in the document | 400 | `KitchenChecks.cs` |
| Meal plan or shopping list request body | 256 KiB | 413 | `KitchenEndpoints.cs` |
| Request body to open a shared link | 1 KiB | 404, as for a link that does not work | `SharingEndpoints.cs` |

The per-user caps (recipes and pictures) are checked by counting and then writing, without a transaction, so two writes
racing at a cap can both pass. It bounds storage; it is not an exact quota. The size limit is soft
too, and small recipes can take an account to about twice its value
([why](ARCHITECTURE.md#concurrency-and-race-conditions)). The limits of public recipes are soft in the same way, except
the 50 in all on PostgreSQL, and an update that makes nothing larger is not refused, also over a limit.

The web app has copies of the recipe, meal plan, shopping list and import limits. Tests compare them
with the C# source (`test/apiLimits.test.mjs`, `test/parsePastedRecipe.test.mjs`,
`test/importPlan.test.mjs`), so a limit changes on both sides in one commit.

## Changing stored data

Read this before you add, rename or remove a stored field, or change a limit. There is no migration
step: a document keeps its old shape until someone saves it again. So code and data of different ages
always meet:

- **Old data, new code.** A document saved before the change, a restored backup or an older exported file
  does not have the new field.
- **New data, old code.** A browser tab stays on the version it loaded, because nothing tells it to
  reload. After a [rollback](setup.md#undo-a-bad-deploy) the older API reads what the newer one saved.

**What the code does for you**

- The API reads a recipe, meal plan, shopping list or share record that lacks a field with the default in
  `StoredDefaults.cs`, or beside a type that only one store uses (`IStoredBlank.cs`).
- When the API saves a changed recipe, meal plan or shopping list, it keeps the stored fields it does not
  know, also in each row, which it finds by its `id`. Those of a removed row are lost. So a rollback does
  not erase a new field, unless it goes back to a version without `StoredDefaults.cs`.
- A recipe update changes only the fields that were sent (`RecipeBuilder`), so an old tab leaves a new one
  as it is.
- An unknown field in a request is ignored, not refused. After a rollback, what a newer tab sends in it is
  not saved.

**What it does not do**

- The meal plan and the shopping list are sent whole. A tab sends back the simple fields it does not know:
  text, numbers, true or false, and lists of these, up to about 2,000 characters a row. It saves nothing
  when the document holds something else it cannot hold, such as a new field with an object in it, a longer
  text or more rows, and asks the user to reload (`src/utils/storedDocument.ts`). So keep a new field
  simple. Tabs opened before the web app had that file still cut long texts and drop extra rows and unknown
  fields when they save.
- In these two documents the API refuses a missing field with a 400 (`KitchenBuilderTests`), so make a new
  one optional.
- Rows are saved as they are sent, a recipe's ingredients too. Once the API knows a new field in a row, a
  save without it clears the stored value, and an old tab never sends one in an ingredient. So when it is
  not sent, make the API keep the value stored in the row with the same `id`.

**The order: read first, write later.** The version that can read the new shape goes live before the one
that writes it. That takes two pushes. One push with both deploys the API first, but then no earlier version
knows the new shape if you must roll back.

**A nested field in a meal plan or shopping list row needs one more push, before these two:** the web app
that knows it. If the API returns such a field first, even as a default, nobody with rows can save until
they load the new web app.

**A new kind of document** needs a version that can delete it before the first one is written. An API older
than [deleted recipes](#deleted-recipe) does not know theirs: "Delete My Data" there would leave them until
their 30 days are over. So they have a switch, the setting `DeletedRecipes__Enabled`:

- **Before the first release that has them,** set it to `false`. Once that version is live and healthy, remove it.
- **While it is off,** the web app's delete is refused with a 409, because it asks for a delete that can be undone.
  A tab from before the feature deletes for good, as it always did. What is kept already can still be listed,
  restored and deleted. Any value but `true` is off; one that is neither `true` nor `false` is also logged as a
  warning at start-up.
- **To check it,** look for the line `Recently deleted (DeletedRecipes:Enabled) is on.` or `is off.`, which the API logs
  once at each start. A mistyped setting name leaves it on. From outside, while signed in:
  `DELETE /api/recipes/<an ID that does not exist>?undo=true` is a 409 while it is off and a 404 while it is on. Make the
  ID up: while it is on, this deletes a recipe that exists.
- **Once one has been written, do not roll back behind that version.** Turn the switch off and fix forward.

The [links to the app's recipes](#links-to-the-apps-recipes) need no switch. An API older than them does not read
their document, and while it runs:

- The demo shows the app's recipes that were replaced or turned off. The owner's version of one that was turned off
  stays away, because Off also takes it out of the demo as stored, unless that second step had failed.
- A new account gets a sample and the owner's version of it as two recipes.
- With more than 20 public recipes, updating one is refused until enough are removed. Removing works.
- Publishing a recipe again drops its `appPhoto`, so it is without a photo until it is published again by the newer
  version.
- "Delete my data" leaves the links.

The links are kept meanwhile, so going forward again brings back what they say.

| Change | First push | Later push |
| --- | --- | --- |
| Add a field | The API reads and accepts it, optional and with a default in `StoredDefaults.cs`. A new kind of row has an `id`. The web app reads it. | The web app lets the user fill it in. |
| Remove a field | In a recipe, the web app stops using it. Recipes from the API are not checked in the browser, so a tab that still uses the field can fail without it. In the meal plan or the shopping list, the API stops requiring it, or a save without it is a 400. | In a recipe, the API stops reading it. In the other two, the web app stops using it, and the API stops reading it in a push after that. |
| Raise a limit | The web app reads up to the new limit, with a separate constant. Without that, the shared page refuses a recipe over the limit, and a longer meal plan or shopping list is shown in part and not saved. | `RecipeRules.cs` or `KitchenRules.cs` and the web app's copy, together. |

- **Never rename a stored field, change its type or meaning, or use a removed name again.** Add a new field
  instead. To rename it only in the C# code, keep the JSON name with
  `[property: JsonPropertyName("...")]`.
- **A removed field stays in the stored documents,** as one the API does not know. To erase the values you
  need a separate job.
- **Lowering a limit** leaves longer data in the store. A longer recipe can still be read, and an update is
  refused only if it sends that field (`RecipeTextLimits.cs`). But the recipe form sends every field, so
  the user must shorten the text before saving. Do not lower a limit of the meal plan or the shopping list:
  the web app would show a longer one in part and save no change to it, so the user could not shorten it.
- **After raising a limit,** the older API still reads the longer data, but refuses a save that sends it.
  Check the request body limits above too.
- **The number of tags and the number ranges of a recipe are different.** The API does not refuse a value
  over them: it drops the extra tags and moves the number into the range, and says nothing
  (`RecipeBuilder.cs`). After lowering one, or after raising one and rolling back, the next save from the
  recipe form does that to the stored values. With tags it does so only while the web app's limit is higher
  than the API's: over its own limit the form asks the user to remove some first (`RecipeTagsField.tsx`).
- Leave time between the two pushes, so that old tabs are closed or reloaded. The app cannot tell you when
  that is.

**Tests to extend**

| Part | Tests |
| --- | --- |
| Defaults, "not sent", limits | `RecipeBuilderTests`, `RecipeTextLimitsTests`, `KitchenBuilderTests` |
| Every store saves and reads it | `RecipeRepositoryContract`, `UserDocumentStoreContract`, `CosmosRecipeRepositoryTests` |
| Older and newer stored documents | `StoredShapeContract`, `StoredShapeEndpointTests` |
| Requests, unknown and missing fields | `RecipeEndpointTests`, `KitchenEndpointTests` |
| What a stranger with a link sees | `RecipeSharingServiceTests`, `test/sharedRecipePage.test.mjs` |
| The web app's readers | `test/recipeSanitize.test.mjs`, `test/kitchenApi.test.mjs`, `test/userDocument.test.mjs` |
| An older tab and a newer meal plan or shopping list | `test/newerDocument.test.mjs` |

Some of these tests hold today's limits as numbers on purpose, so changing a limit means deciding to
change them.

**Example: add an optional `cuisine` to a recipe**

First push:

1. `Recipe.cs`: add `string? Cuisine` as the last parameter, without a C# default, so that nothing compiles
   until `StoredDefaults.cs` has one too: null, which is not stored. `StoredShapeContract` must then list
   it as optional, like `ImageUrl`. (`Photo` is the one field with a C# default: no request sets it.)
2. `RecipeRules.cs`: add `MaxCuisineLength`. Add the same number to `RECIPE_LIMITS` in
   `src/utils/pastedLimits.ts`, or `parsePastedRecipe.test.mjs` fails.
3. `RecipeInput.cs` and `RecipeInputMapper.cs`: read it from the request. `RecipeBuilder.cs`: not sent
   keeps the stored value, and blank clears it. `RecipeTextLimits.cs`: check it only when it was sent.
4. `src/types/recipe.ts`: add `cuisine?: string`. It stays optional, because an older API does not send it.
   Then the type-check fails until two lists have it: `src/api/recipeSanitize.ts` reads it, or the demo
   would lose it at the next load, and `src/hooks/useDuplicateRecipe.ts` copies it.
5. Leave `SharedRecipe.cs` alone, unless strangers with a link should see it. A test lists its fields.

Later push:

1. Add it to the form (`buildRecipeInput.ts`) and show it.
2. `src/api/retriedConflict.ts`: add how it is compared, or a save that was sent twice can ask about a
   conflict that is not there.

## Throttling and failures

The SDK retries a throttled request (429) once, waiting at most 5 seconds, then the API returns
429 with `Retry-After`. PostgreSQL with no connection left, or a lock not got in time, is the same 429
(`PostgresFailures.cs`). Timeouts and outages return 503; the API gives up on one call to the database
after 20 seconds (`CosmosCallLimit.cs`, `PostgresCallLimit.cs`). The web app retries those with capped, jittered backoff.
See [ARCHITECTURE.md](ARCHITECTURE.md#failures-and-retries).

## Seed data

Every account gets the sample recipes in `server/src/RecipeVault.Infrastructure/Samples/
sample-recipes.json` the first time it signs in, with the [public recipes](ARCHITECTURE.md#public-recipes)
that the site's owner marked for new accounts. Users can restore missing samples or reset them
from the app. The web app's copy in `src/data/seedRecipes.ts` must match; a test enforces it.

## Local JSON file store

Used when `Database:Provider` is `LocalFile`, or is missing while `Cosmos:Endpoint` is blank (local
development and the end-to-end tests). Never on Azure: on App Service (`WEBSITE_SITE_NAME` set) either one stops the API at
start-up with a message naming the setting.

| File | Holds |
| --- | --- |
| `<content root>/.data/recipes.json` (or `LocalStore:FilePath`) | One JSON array of every user's recipes |
| `<file>.samples.json` | The user ids whose samples were seeded |
| `<file>.idempotency.json` | Idempotency records; those older than 24 hours are pruned on write |
| `<file>.documents.json` | Every user's meal plan and shopping list |
| `<file>.shares.json` | Share records and lookups |
| `<file>.public.json` | The public recipes, each with its photo |
| `<file>.builtins.json` | The links to the app's recipes; no file while there are none |
| `<file>.deleted.json` | Deleted recipes that are still kept, each with its photo, and the 24-hour records of restores |

- Every write goes to `<file>.tmp` first and then replaces the file, so a crash never leaves
  half a file.
- A lock per file serialises each read-modify-write.
- A recipe's version is a SHA-256 of its stored JSON. The meal plan, the shopping list, a public recipe and the links get a new
  random version on every write.
- A file that cannot be read is an error; it is never reset, so data is not overwritten.

## Recovery

- **A recipe deleted by mistake:** its owner restores it from **Recently deleted** in the app, for 30 days
  ([deleted recipes](ARCHITECTURE.md#deleted-recipes)). Only after that is a backup needed.
- **On PostgreSQL,** the app's [own backups](#backups) take the place of the next two: there is no point-in-time
  restore in Azure and no delete lock.
- **Restore to a point in time:** continuous backup restores the account to any moment in the
  last 7 days, into a new account. See Microsoft's docs for
  [Cosmos DB point-in-time restore](https://learn.microsoft.com/azure/cosmos-db/restore-account-continuous-backup).
  Step by step, with cost and how to point the API back: [RESTORE.md](RESTORE.md).
  **It can make recipes public again** that the site's owner removed from public or turned off since that moment: check the
  "Manage demo" page after a restore.
- **Accidental delete:** the `cosmos-cannot-delete` lock stops the account, database or container
  being deleted until the lock is removed. See [setup](setup.md#tear-down).
- **One user's data:** a user's documents have their `userId`, so one user's data can be found,
  exported or removed with a single-partition query. The exception is the lookups of their shared
  links: each share record's `tokenHash` names the partition of its lookup (`share:<tokenHash>`).
  Remove the lookup before the record, or nothing says where it is.
- **Delete my data:** `DELETE /api/me/data?parts=...` (with `X-Confirm-Delete-All:
  delete-chosen-data`) deletes the named parts, a comma-separated list, of the signed-in user's data:

  | Part | Deletes | Leaves |
  | --- | --- | --- |
  | `recipes` | The recipes' shared links (each lookup, then its share record), every recipe, any link made meanwhile, then the idempotency records; before all this, and once more after it, the [deleted recipes](#deleted-recipe) still kept and, for the site's owner, the public recipes and the [links](#links-to-the-apps-recipes) | The meal plan, whose entries keep their copied titles, and the shopping list |
  | `mealPlan` | The meal plan | Everything else |
  | `shoppingList` | The shopping list | Everything else |

  Without `parts` (and with the older header value, `delete-all-my-recipes`) it does what `recipes`
  does. It works by point deletes (Cosmos DB's
  delete-by-partition-key is a preview feature and is not used); a document already gone (404) is
  skipped, not counted and not an error. The samples marker stays in every case, so the samples do
  not come back. It is not atomic: a throttled delete stops it with a 429, and calling it again
  finishes the job. There is no undo, except from a backup of everything: on PostgreSQL one of the app's [own backups](#backups), on
  Cosmos DB a point-in-time restore of the whole account.
