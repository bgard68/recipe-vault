# Backup and restore

[Back to the main README](../README.md)

How RecipeVault's data is backed up, and how to get it back: the whole Cosmos DB account from
Azure's backup, or one user's recipes from a JSON file they exported in the app.

Anything marked *unverified* below was not confirmed by the Microsoft or GitHub docs linked
next to it, or by this repository's code. Check it before relying on it.

## Contents

1. [What is backed up](#what-is-backed-up)
2. [Choose a way back](#choose-a-way-back)
3. [Restore the Cosmos DB account (point in time)](#restore-the-cosmos-db-account-point-in-time)
4. [Point the API at the data again](#point-the-api-at-the-data-again)
5. [Cost of a restore](#cost-of-a-restore)
6. [If the account uses periodic backup](#if-the-account-uses-periodic-backup)
7. [Self-service: export and import in the app](#self-service-export-and-import-in-the-app)
8. [Restore one user from an exported file](#restore-one-user-from-an-exported-file)

## What is backed up

From `infra/main.bicep` (the `cosmosAccount` resource):

| Item | Value |
| --- | --- |
| Backup policy | **Continuous**, tier `Continuous7Days`: point-in-time restore to any moment in the last **7 days** |
| Backup storage redundancy | Not set in the template. For continuous backup, Microsoft's default is locally redundant storage, or zone-redundant where the region has availability zones, and it cannot be changed ([continuous backup](https://learn.microsoft.com/azure/cosmos-db/continuous-backup-restore-introduction#backup-storage-redundancy)). The template sets `isZoneRedundant: false` on the account's one region. |
| Free tier | `enableFreeTier: true` |
| Keys | Disabled (`disableLocalAuth: true`); the API uses its managed identity and Cosmos DB RBAC |
| Delete protection | `CanNotDelete` lock `cosmos-cannot-delete` on the account |
| Database / container | `RecipeVaultDb` / `Recipes`, partition key `/userId`, `defaultTtl: -1` |
| Resource group | One for the whole app; [setup](setup.md) uses `rg-recipevaultapp` by default |

Microsoft backs up changes on a continuous-backup account within about 100 seconds, without
using the account's throughput
([continuous backup](https://learn.microsoft.com/azure/cosmos-db/continuous-backup-restore-introduction)).

An account that existed before with the default **periodic** backup is migrated to continuous
when `infra/main.bicep` is deployed, and that cannot be undone; see the warning in
[setup](setup.md#run-it). If you removed the `backupPolicy` block before provisioning, your
account uses periodic backup: see [If the account uses periodic backup](#if-the-account-uses-periodic-backup).

## Choose a way back

| What happened | Do this |
| --- | --- |
| One user deleted a recipe in the last 30 days | They look in **Recently deleted** first (beside Refresh; on a phone, **More > Recently deleted**) and choose Restore: the recipe comes back with its photo. Free, no Azure access needed. It keeps at most 100 recipes and 20 MB, the oldest go first, and **Delete My Data** empties it ([how it works](ARCHITECTURE.md#deleted-recipes)). |
| One user lost or broke their own recipes, and has an export from before | [Restore one user from an exported file](#restore-one-user-from-an-exported-file). Free, no Azure access needed. |
| One user's data is wrong, no export, within 7 days | Restore the account to a new account, copy that user's recipes out as a file, then [import it as that user](#restore-one-user-from-an-exported-file). Delete the restored account. |
| Everyone's data is wrong (a bad deploy, a bulk mistake), within 7 days | Restore the account, then [point the API at it](#point-the-api-at-the-data-again) or copy the data back. |
| Older than 7 days | Azure's backup cannot help; only exported files can. |

## Restore the Cosmos DB account (point in time)

With continuous backup the restore is **self-service**: no support request. It always creates a
**new account**; it never overwrites the live one
([continuous backup](https://learn.microsoft.com/azure/cosmos-db/continuous-backup-restore-introduction#what-is-restored-into-a-new-account)).

1. **Pick the moment.** A UTC time inside the last 7 days, before the damage. For a live
   account Microsoft recommends checking the
   [latest restorable timestamp](https://learn.microsoft.com/azure/cosmos-db/get-latest-restore-timestamp).
   The portal's event feed shows database and container changes, not item changes.
2. **Start the restore into the app's one resource group.** Never create a second resource
   group for it. In the portal: the Cosmos DB account > **Point In Time Restore**, choose the
   time, the account's region, **Entire account** (or the `RecipeVaultDb` database; its
   containers share throughput, so a single container cannot be restored on its own), the
   resource group `rg-recipevaultapp`, and a new account name. Or with the Azure CLI
   ([restore with the CLI](https://learn.microsoft.com/azure/cosmos-db/restore-account-continuous-backup#restore-an-account-using-azure-cli)):

   ```powershell
   $rg = "rg-recipevaultapp"
   $source = az cosmosdb list --resource-group $rg --query "[0].name" --output tsv
   az cosmosdb restore `
     --resource-group $rg `
     --account-name $source `
     --target-database-account-name "$source-restored" `
     --restore-timestamp "2026-12-20T09:00:00+0000" `
     --location "<the account's region, e.g. centralus>"
   ```

   Do **not** pass `--disable-ttl True`. The container's `defaultTtl: -1` expires only the
   24-hour idempotency records, the one-hour lookups of shared links that were never finished, and the
   [deleted recipes](DATABASE.md#deleted-recipe) that are kept for 30 days, with the 24-hour records of
   their restores. Recipes have no `ttl`, so keeping TTL on deletes none of them, and turning it off would
   keep all of these for ever. (Microsoft warns
   that a restore keeps TTL by default and that this can delete data: here that is a deleted recipe whose
   30 days are over, which is not in the restored account.)
3. **Wait** until the new account's status changes from *Creating* to *Online* (portal
   notifications). Do not delete or change the source account while the restore runs.
4. **Know what is not restored.** Microsoft lists firewall and network settings, data-plane RBAC,
   role assignments, stored procedures and some regions as not restored, and says the
   throughput setting may not be restored
   ([what isn't restored](https://learn.microsoft.com/azure/cosmos-db/continuous-backup-restore-introduction#what-isnt-restored)).
   For RecipeVault that means:
   - the API's managed identity has **no access** to the restored account until you add its
     role assignment (next section);
   - **you** may be refused too when you read or copy the recipes (see
     [Give yourself access to the data](#give-yourself-access-to-the-data));
   - the restored account has **no delete lock**;
   - check the restored database's throughput (`RecipeVaultDb` is provisioned at 400 RU/s).
   - Whether the account's 1,000 RU/s throughput cap (`totalThroughputLimit`) carries over is
     *unverified*: check `capacity` with `az cosmosdb show`.
   - Whether `disableLocalAuth` carries over to the restored account is *unverified*: check
     `az cosmosdb show --name "$source-restored" --resource-group $rg --query disableLocalAuth`.
5. **The restored account is not free tier.** A subscription can have only one free-tier
   account, and free tier can only be chosen when an account is created
   ([free tier](https://learn.microsoft.com/azure/cosmos-db/free-tier)). The live account
   already holds it, so the restored account is billed at normal rates for as long as it
   exists. Whether a restore can opt into free tier at all is *unverified*; with the live
   account still present it could not get it anyway.

Permissions: the portal's restore pane needs
`Microsoft.DocumentDB/locations/restorableDatabaseAccounts/*/read`; see
[restore permissions](https://learn.microsoft.com/azure/cosmos-db/continuous-backup-restore-permissions).

## Give yourself access to the data

Owning the subscription does not by itself let you read the recipes. Keys are switched off on the live
account (`disableLocalAuth`), and `infra/main.bicep` gives a data role to the API only. If Data Explorer
or a copy tool is refused, give yourself a data role on that account: Built-in Data Reader, as below, to read
or export, or Built-in Data Contributor (the same id ending in `2`) on the account you write to. *The options
were checked against `--help`; the command has not been run.*

```powershell
$rg = "rg-recipevaultapp"
$me = az ad signed-in-user show --query id --output tsv
az cosmosdb sql role assignment create --account-name "<account>" --resource-group $rg `
  --role-definition-id 00000000-0000-0000-0000-000000000001 --scope "/" --principal-id $me
```

Either role can read every user's recipes, and the second can change and delete them, so remove it when you
are done: list the assignments
with `az cosmosdb sql role assignment list`, and pass yours to `az cosmosdb sql role assignment delete`.
Leave the API's own.

## Point the API at the data again

The API finds its data through three app settings on the App Service web app, set by
`infra/main.bicep`:

| Setting | What it holds |
| --- | --- |
| `Cosmos__Endpoint` | The account's document endpoint |
| `Cosmos__DatabaseId` | `RecipeVaultDb` |
| `Cosmos__ContainerId` | `Recipes` |

A restore keeps the database and container names, so only `Cosmos__Endpoint` would change.
There are two ways back; the first is preferred.

### Preferred: copy the data back into the live account

The live account keeps the free tier, the delete lock and the API's role assignment, and no
setting changes. Copy what you need out of the restored account and back into the live one,
then delete the restored account.

- **One or a few users:** use the per-user route in
  [Restore one user from an exported file](#restore-one-user-from-an-exported-file), with a file
  built from the restored account (step 2 there).
- **Everyone:** this repository has no bulk copy tool. Microsoft's options include
  [container copy jobs](https://learn.microsoft.com/azure/cosmos-db/container-copy) (preview;
  they copy a whole container into a target container you create first, with the source's
  writes stopped) and
  [Azure Data Factory](https://learn.microsoft.com/azure/data-factory/connector-azure-cosmos-db).
  Whether either can copy from the restored account into the live account's existing
  `Recipes` container, and what it costs, is *unverified*: check before using it. Copy with the
  API stopped, so users do not write in between. If a bulk copy is not practical, the
  alternative below is the quicker route.

### Alternative: switch the API to the restored account

Faster, but the app then runs on a billed account with no delete lock, outside what
`infra/main.bicep` manages. Use it only as a stopgap.

1. Give the API's managed identity the Cosmos DB Built-in Data Contributor role
   (`00000000-0000-0000-0000-000000000002`, as in `infra/main.bicep`) on the restored account,
   for example with `az cosmosdb sql role assignment create` (*command from memory, check
   `--help` before running*).
2. Set `Cosmos__Endpoint` on the web app to the restored account's document endpoint, for
   example with `az webapp config appsettings set`. Changing an app setting restarts the app.
3. Check that `/api/health` answers with the header `X-Store-Check: ok` (since it restarted, the API
   has reached the restored database), and sign in. `pending` means it is still trying; `failed` that
   it cannot reach the database, for example because of step 1.

**Re-running provisioning switches it back.** `infra/main.bicep` sets `Cosmos__Endpoint` to
the account it deploys (the original one), so the next `provision-azure.ps1` or `setup-all.ps1`
run points the API at the original account again. To go back on purpose, do exactly that, or
set `Cosmos__Endpoint` back by hand, after copying any new data across.

**Shared links come back too.** The restored account holds the sharing records as they were at the
restore point, so a link its owner turned off since then works again (*reasoned from how links are
stored, not tested*). If sharing is on, then before switching set `Sharing__Enabled` to `false` on the web app, and leave it
off until you have decided what to do about those links
([settings](setup.md#shared-links-settings-and-takedown)).

Delete the restored account once you no longer need it; it is billed every hour it exists.

## Cost of a restore

From [continuous backup pricing](https://learn.microsoft.com/azure/cosmos-db/continuous-backup-restore-introduction#pricing):

- The **7-day tier has no backup storage charge**. The 30- and 35-day tiers do.
- **Every restore is charged once**, by the amount of data restored. Microsoft's West US example
  is $0.15 per GB; prices vary by region, see
  [Azure Cosmos DB pricing](https://azure.microsoft.com/pricing/details/cosmos-db/).
- The **restored account** is billed for its throughput and storage at normal rates, since it
  cannot be the free-tier account (see above). How much depends on the throughput it ends up
  with; *unverified*, check the pricing page and the account's throughput after the restore.

So a restore is not $0. Keep the restored account only as long as the copy takes, and expect the
$1.00 budget alert from [setup](setup.md#cost) to fire.

## If the account uses periodic backup

Only if you removed the `backupPolicy` block from `infra/main.bicep` before provisioning. From
[periodic backup](https://learn.microsoft.com/azure/cosmos-db/periodic-backup-restore-introduction):

- By default a full backup every **4 hours**, keeping the latest **two**; the interval and
  retention can be changed in the portal.
- Backups are geo-redundant (replicated to the region's pair).
- You cannot restore it yourself: **open a support request** and Microsoft restores into a
  **new account** in the write region. Account keys, RBAC assignments, firewall settings and
  documents already expired by TTL are not restored.
- Two backups are free; extra ones are charged for storage.

The rest of this page (pointing the API back, free tier, per-user restore) applies the same way.

## Self-service: export and import in the app

Any signed-in user can keep their own backup, with no Azure access:

- **Export** (the download button in the header, "Export recipes to a file"; on a phone, **More > Export
  recipes**) saves the recipes loaded in the app to `recipe-vault-backup-<YYYY-MM-DD>.json`, a JSON array of recipes
  (`src/hooks/useImportExport.ts`). Sample recipes are included. The button works only once the
  list has loaded.
- **Import** ("Import recipes from a file"; on a phone, **More > Import recipes**) reads a JSON array of recipes, or an object with a
  `recipes` array, and adds them to the signed-in user's account. Import **adds**: it does not
  replace or merge, and every recipe gets a new id. If the list already has some of the file's
  recipes, the app asks first: import only the new ones, import all with copies, or cancel. Only a
  recipe that is exactly the same counts as already there, so one that was changed since the backup
  is added beside the changed one. An import that stopped part-way goes on where it stopped when the
  same file is imported again, **unchanged**, within 24 hours and before reloading the page. When the
  file has to be corrected, first [take out what was imported](#when-an-import-stops-part-way).

Limits that apply to an import (`docs/DATABASE.md`, [Limits](DATABASE.md#limits)):

- At most **100 recipes** and **1 MiB** per import request, and about 1.8 MB per batch. The web app
  splits a larger backup into several requests, so the file itself does not need splitting. A
  recipe too large to import even alone is left out and named.
- At most **1,000 recipes** and **20 MB of recipes per user** in total. A request that would pass
  either is refused, and the import stops there.
- Entries with no title are skipped. Any other invalid entry stops the import: its whole request
  (up to 100 recipes) is refused and later ones are not sent, but earlier ones stay saved. The
  message names the entry by its place in the file, for example
  `Recipe 3: sourceUrl must be an http(s) URL.` (`RecipeDrafts.cs`, `src/utils/importMessage.ts`).

About links: a new recipe's links must be absolute `https` (`RecipeLink.cs`), and an import
makes new recipes. The web app leaves out any `http` link from the backup before it sends it,
and says how many it left out (`withoutHttpLinks` in `src/utils/format.ts`). Any other scheme
(not http or https) is refused and stops the import with the message above, so such a
link must be fixed or removed in the file first.

### When an import stops part-way

What to do depends on whether the file has to change (`src/utils/importMessage.ts`):

| The message says | Do this |
| --- | --- |
| "import it again unchanged" (the service failed, not the file) | Import the same file again, before reloading the page. Nothing is added twice. |
| An entry was refused, for example `Recipe 205: ...` | Take the recipes already imported out of the file, correct the entry, and import what is left. Recipes are imported in file order, so those are all the ones before the recipe the message names ("all those before Recipe 201"), except any it lists as too large. |
| Some recipes are too large, and the others are in | Put only the too large ones, made smaller, in a new file. Importing the same file again would add the others again. |
| "may be saved already" | The service did not confirm those recipes. Check the list in the app for them before importing a corrected file. |

"Recipe 201" is the 201st entry of the file's array, entries without a title included.

## Restore one user from an exported file

1. **Get the file.** Either the user's own export, or, after an account restore, the user's
   recipes copied out of the **restored** account: in the portal's Data Explorer on the
   restored account (if it refuses you, [give yourself access](#give-yourself-access-to-the-data)), query the `Recipes` container for that user's partition, for example
   `SELECT * FROM c WHERE c.userId = "<user id>" AND NOT IS_DEFINED(c.docType)`, and save the
   results as a JSON array. The user id is the token's `oid` claim (or `sub`); see
   [ARCHITECTURE.md](ARCHITECTURE.md#when-an-account-is-compromised). The `docType` filter
   leaves out the other documents (the samples marker, idempotency records, meal plan, shopping
   list, share records, pictures and deleted recipes), which have a `docType`; recipe
   documents have none ([DATABASE.md](DATABASE.md#recipe)). This route does not bring back the meal
   plan, the shopping list or shared links. Other fields in the results
   (`id`, `userId`, `_rid`, `_etag`, `createdAt` and the like) can stay in the file: the API
   reads only the recipe's own input fields from each entry (`RecipeInputMapper.cs`) and saves
   under the signed-in user (`RecipeDrafts.ForImport`). Imported recipes get new ids and new
   created and updated times.
2. **Check the file.** It should be a JSON array of recipes. It does not need splitting: the web
   app sends a large file in several requests.
3. **Clear what it replaces, if needed.** Import adds, so if the broken recipes are still in the
   account, the user deletes them first (or keeps both and tidies up afterwards). Mind the
   limits of 1,000 recipes and 20 MB.
4. **The user signs in and imports.** Header > Import (on a phone, More > Import recipes) > pick the file. The app shows
   "Imported N recipes", or how many were not imported, why, and
   [what to do next](#when-an-import-stops-part-way). A large file can pause for up to a
   minute at a time for the rate limit; keep the page open. An import has to be done by the user
   themself: it always saves under whoever is signed in.
5. **Check** the count and a few recipes, then delete the file if it came from the restored
   account, and delete the restored account once nothing else needs it.
