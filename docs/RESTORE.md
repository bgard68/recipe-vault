# Backup and restore

[Back to the main README](../README.md)

How RecipeVault's data is backed up, and how to get it back: the whole Cosmos DB account from
Azure's backup, the PostgreSQL database from the app's own backup, or one user's recipes from a JSON
file they exported in the app. The live app has used PostgreSQL since 1 January 2027; which database an app uses
is in `Database__Provider` on its API web app. For Cosmos DB, "live account" below means the one the app uses.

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
9. [Restore the PostgreSQL database from the app's own backup](#restore-the-postgresql-database-from-the-apps-own-backup)

## What is backed up

This is for Cosmos DB; PostgreSQL has [a section of its own](#restore-the-postgresql-database-from-the-apps-own-backup). From `infra/main.bicep` (the `cosmosAccount` resource):

| Item | Value |
| --- | --- |
| Backup policy | **Continuous**, tier `Continuous7Days`: point-in-time restore to any moment in the last **7 days** |
| Backup storage redundancy | Not set in the template. For continuous backup, Microsoft's default is locally redundant storage, or zone-redundant where the region has availability zones, and it cannot be changed ([continuous backup](https://learn.microsoft.com/azure/cosmos-db/continuous-backup-restore-introduction#backup-storage-redundancy)). The template sets `isZoneRedundant: false` on the account's one region. |
| Free tier | `enableFreeTier: true` |
| Keys | Disabled (`disableLocalAuth: true`); the API uses its managed identity and Cosmos DB RBAC |
| Delete protection | `CanNotDelete` lock `cosmos-cannot-delete` on the account |
| Database / container | `RecipeVaultDb` / `Recipes` unless `Cosmos__ContainerId` on the API web app names another container, partition key `/userId`, `defaultTtl: -1` |
| Resource group | One for the whole app; [setup](setup.md) uses `rg-recipevaultapp` by default |

Microsoft backs up changes on a continuous-backup account within about 100 seconds, without
using the account's throughput
([continuous backup](https://learn.microsoft.com/azure/cosmos-db/continuous-backup-restore-introduction)).

An account that existed before with the default **periodic** backup is migrated to continuous
when `infra/main.bicep` is deployed, and that cannot be undone; see the warning in
[setup](setup.md#run-it). If you removed the `backupPolicy` block before provisioning, your
account uses periodic backup: see [If the account uses periodic backup](#if-the-account-uses-periodic-backup).

## Choose a way back

The rows that say 7 days are for Cosmos DB. The live app uses PostgreSQL: there, use
[the app's own backup](#restore-the-postgresql-database-from-the-apps-own-backup) instead of them.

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

This is for Cosmos DB. Owning the subscription does not by itself let you read the recipes. Keys are switched off on the
account (`disableLocalAuth`), and `infra/main.bicep` gives a data role to the API only. If Data Explorer
or a copy tool is refused, give yourself a data role: Built-in Data Reader, as below, to read
or export, or Built-in Data Contributor (the same id ending in `2`) to write. Never give either on the whole account (`/`):

- **Reader:** on the one database, as below.
- **Contributor:** only on the one container you write to, with `--scope "/dbs/RecipeVaultDb/colls/<container>"`. When you
  [go back from PostgreSQL](setup.md#go-back-to-cosmos-db), that is the new container. So the old one, `Recipes`, which is the only
  untouched copy then, never becomes writable for you.

*The reader role was given this way for the move to PostgreSQL, and was enough for
`RecipeVault.DataCopy` to read everything. The contributor role, and Data Explorer with either, were not tried.* It can take some
minutes until it works.

```powershell
$rg = "rg-recipevaultapp"
$me = az ad signed-in-user show --query id --output tsv
az cosmosdb sql role assignment create --account-name "<account>" --resource-group $rg `
  --role-definition-id 00000000-0000-0000-0000-000000000001 --scope "/dbs/RecipeVaultDb" --principal-id $me
```

Either role can read every user's recipes, and the second can change and delete them, so remove it when you
are done: list the assignments
with `az cosmosdb sql role assignment list`, and pass yours to `az cosmosdb sql role assignment delete`.
Leave the API's own. A restored account has no delete lock, so nothing should stand in the way there. On the app's own
account the lock `cosmos-cannot-delete` covers the role assignments too ([why](setup.md#tear-down)), so Azure will probably refuse. *Not
tried.* Then the role stays until the lock is off, for example on the day the old database is deleted.

## Point the API at the data again

The API finds its data through three app settings on the App Service web app, set by
`infra/main.bicep`:

| Setting | What it holds |
| --- | --- |
| `Cosmos__Endpoint` | The account's document endpoint |
| `Cosmos__DatabaseId` | `RecipeVaultDb` |
| `Cosmos__ContainerId` | The container the API uses: `Recipes`, or the new one made for going back from PostgreSQL. `provision-azure.ps1` keeps the live one; a deployment of `infra/main.bicepparam` by hand needs it in `RV_COSMOS_CONTAINER_ID` |

A restore keeps the database and container names, so only `Cosmos__Endpoint` would change.
There are two ways back; the first is preferred.

### Preferred: copy the data back into the live account

The live account keeps the free tier, the delete lock and the API's role assignment, and no
setting changes. Copy what you need out of the restored account and back into the live one,
then delete the restored account.

- **One or a few users:** use the per-user route in
  [Restore one user from an exported file](#restore-one-user-from-an-exported-file), with a file
  built from the restored account (step 2 there).
- **Everyone:** this repository has no tool that copies from one Cosmos DB account to another (`RecipeVault.DataCopy`
  copies only between Cosmos DB and PostgreSQL). Microsoft's options include
  [container copy jobs](https://learn.microsoft.com/azure/cosmos-db/container-copy) (preview;
  they copy a whole container into a target container you create first, with the source's
  writes stopped) and
  [Azure Data Factory](https://learn.microsoft.com/azure/data-factory/connector-azure-cosmos-db).
  Whether either can copy from the restored account into the live account's existing
  container (`Cosmos__ContainerId`), and what it costs, is *unverified*: check before using it. Copy with the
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
   restored account (if it refuses you, [give yourself access](#give-yourself-access-to-the-data)), query the container named in `Cosmos__ContainerId` for that user's partition, for example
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

## Restore the PostgreSQL database from the app's own backup

For when `Database__Provider` is `Postgres`. Neon's free plan keeps only 6 hours of history, so the app makes
backups of its own (`server/src/RecipeVault.Infrastructure/Postgres/Backup`), and
`server/tools/RecipeVault.Restore` opens them on your PC.

> **What was deleted since the backup comes back, and you have to delete it again by hand.** That is true of
> recipes, pictures, shared links that were turned off, and of everything a user removed with **Delete My
> Data**. The app keeps no list of those deletions and applies none after a restore: that is planned, not
> built. Do [step 5](#5-repeat-the-deletions-by-hand) before you let anybody back in.

### What there is

| Item | Value |
| --- | --- |
| Where | The folder `recipevault-backups` on the API's own disk: `/home/recipevault-backups` on App Service. It is not a second place: if the web app is deleted, they are gone, so copy one to your PC now and then |
| When | At most once a day, set off by the first use of the day, and only when something changed; once a week above 60 MB. Nearly 30 days after the newest one, a new one is made in any case |
| How many | Up to 30, and fewer when they take more than 300 MB together. None older than 30 days, with [some exceptions](#what-can-stay-longer-than-30-days) |
| How far back they go | With a backup every day, 30 days while one is under about 10 MB. At 20 MB it is about 15 days, at 40 MB about 7. At the move the data was about 2.7 MB, nearly all of it pictures. Look at the size of the newest backup now and then |
| Azure's own copies | None on the free plan. On a paid App Service plan (Basic or higher) Azure copies everything in `/home` every hour, these backups too, keeps the copies for 30 days, and that [cannot be stopped](https://learn.microsoft.com/azure/app-service/manage-backup#automatic-vs-custom-backups). What a user deleted could then be in a copy for up to 30 days longer than the app keeps it. They are as locked as the backups themselves. Mend the [privacy page](setup.md#7-set-the-privacy-and-terms-links) before you move to such a plan |
| Locked with | The public key in `Backup__PublicKey`. Only the private key on your PC opens them, and only with its passphrase. **Without both, nobody can open a backup, and there is no way around that** |
| How they are doing | The header `X-Backup` on `/api/health`, such as `ok; age-hours=12; checked-hours-ago=3`. `off`: no key is set. `failed`: the log says with what. `smaller`: the newest holds less than half of an older one, so look whether recipes got lost. Only then it ends with `; full-copy-days-left=9`, the whole days until the newest full one is deleted |

### What can stay longer than 30 days

What users deleted is still in older backups, so the app deletes each backup before it is 30 days old. These are the exceptions:

- **The newest backup stays when no newer one is made,** whatever its age. While backups fail, that is until the next good one. With
  backups switched off (no `Backup__PublicKey`), or after a return to Cosmos DB, it is until somebody deletes it by hand, in the
  [file manager](#1-get-the-backup) that shows the folder.
- **Nobody and nothing asks the app for anything.** It looks for old backups at the first request of a day; a health check is enough.
- **`Backup__Folder` was changed.** The app only looks in the new folder. Delete the old one by hand.
- **The server's clock was ahead** when a backup was made. The app leaves that one alone until its date has come, and counts the 30
  days from there.
- **A file that cannot be deleted or opened,** for example because it is in use. The app tries again at its next look. A damaged file does not
  say when it was made, so it goes by the date of the file.
- **The copies on your PC,** until you [tidy up](#copies-on-your-pc). The newest stays even then.

The database itself has one too: a recipe whose 30 days in **Recently deleted** are over is deleted at the next use of the database. In a quiet
time that can be up to about four weeks later, when the app renews its backup. With backups switched off it waits until somebody uses the app.

### What you need on your PC

You do not have to be able to program. Do the steps in order, one at a time; each says what to type, what should appear, and
what to do if it does not. Practise once with step 1 and step 2 before you need them.

1. **The .NET 11 SDK,** from [Microsoft's download page](https://dotnet.microsoft.com/download/dotnet/11.0). Take the **SDK**, not
   the "Runtime". Then open a new PowerShell window and type `dotnet --list-sdks`. One line has to start with `11.`.
2. **A current copy of this repository.** On its GitHub page choose **Code > Download ZIP** and unpack it, or run `git pull` in a
   copy you have. An old copy may not be able to read a new backup.
3. **PowerShell, in the repository's folder.** Every command below that starts with `dotnet` is typed there. To get there: in File
   Explorer open the folder that holds `README.md` and `server`, click the address bar, type `powershell` and press Enter. To
   check, type `dir server\tools`. `RecipeVault.Restore` has to be in the list. The first `dotnet run` needs the internet and can take a
   few minutes.
4. **A way to run SQL on the database.** The **SQL Editor** in Neon's console is enough: everything below is plain SQL. You need
   neither `psql` nor any other program. *Tested on a PostgreSQL 18 of our own, not in Neon's editor.*

What you type into a question for a passphrase or a connection string **does not appear**, not even as dots. Paste it with a right-click,
and press Enter.

### Set it up, once

1. **Make a folder for the key and the copies,** outside the repository and outside OneDrive, Dropbox and the like:

   ```powershell
   New-Item -ItemType Directory -Force "$HOME\recipevault-backup"
   ```

2. **Make the key:**

   ```powershell
   dotnet run --project server/tools/RecipeVault.Restore -- new-key --out "$HOME\recipevault-backup\recipevault-backup-key.pem"
   ```

   It asks for a passphrase of at least 12 characters, twice. Then `The private key is stored.` appears, and below it one long line: the
   public key. If it says `The folder for the new key file is not there.`, do 1 first; no key was made. If it says
   `A file cannot be read or written`, there is most likely a key already. It never writes over one, and neither should you: the old
   backups need it.
3. **Give the app the public key:** copy that one long line into `Backup__PublicKey` on the API web app, in the Azure portal
   (**Settings > Environment variables > App settings**), and apply it. `provision-azure.ps1` keeps it from then on.
4. **Keep a second copy** of the key file, and the passphrase, in two other places. Neither ever goes on the server or into the
   repository.
5. **Try it:** after the next day's use, do [step 1](#1-get-the-backup) and [step 2](#2-check-it). The server cannot tell whether your private
   key fits.

### When the backup alert comes

Once a day `.github/workflows/backup-alert.yml` reads `X-Backup`. It fails, and GitHub then sends a mail, when one of
these is true. The run's log on GitHub (**Actions > Backup alert**) says which.

| The run says | What to do |
| --- | --- |
| The last backup failed | Look for `The backup failed` in the API's log (`az webapp log tail`), which names the cause. The app tries again after 1 hour, then 4, then once a day, when somebody uses it |
| The newest backup is 672 hours old or more | The app should have made a new one after 27 days. Look in the log in the same way, and use the app once to set one off |
| The app uses PostgreSQL and makes no backups | `Backup__PublicKey` is not set: [set it](#set-it-up-once) |
| The newest backup holds less than half of an older one | If you did not delete a lot yourself, recipes may be lost. Do not wait: [copy the newest full backup to your PC](#1-get-the-backup) now. The message says how many days are left until the app deletes it. This mail comes on Mondays, and every day when fewer than 7 days are left, after a large delete on purpose too |
| No usable answer, or an unknown header | Nothing is known about the backups. Open `/api/health`; if the API is down, mend that first |

The other mails come again each day until it is mended.

**The warning about a smaller backup can stop although recipes are lost.** When the small one has grown to half of the full one
again, it counts as an ordinary backup: the mails stop, and the full one can go before it is 30 days old, after 30 such backups, or at
once when all backups together take more than 300 MB. While the newest is smaller than that, the full one stays until its age. So act on the
first mail. If the last full backup was already weeks old when the recipes were lost, few days are left from the start. After a change
that could have deleted recipes, use the app once on the next day (UTC), because there is at most one backup a day, and then run the
check by hand, which always fails for a smaller backup.

The mail does **not** come:

- for `over-limit`, which is only a warning in the run's log;
- for a backup that is days old in a quiet time, because without changes there is nothing new to save;
- at once: a check can come a day after the failure, and GitHub can run it hours late. After a restart the app may not know of
  a failure until somebody has used it again.

To look now: **Actions > Backup alert > Run workflow**.

Two lines in the API's log bring no mail. `A file in the backup folder could not be opened (<type>)` and
`A file in the backup folder could not be deleted (<type>)`: the app goes on with the other files and tries this one again at its next
look. If a line comes back for days, look at the folder ([how](#1-get-the-backup)): what users deleted may be in that file for
[longer than 30 days](#what-can-stay-longer-than-30-days).

`The backups take <number> bytes, which is more than Backup:MaxTotalMegabytes, and none of them can go yet` needs nothing of its own: a full
backup is kept beside smaller ones, and the mail about the smaller backup comes anyway. If a file could not be deleted, the line above says so.

### 1. Get the backup

*Unverified: this has not been tried on the live app.*

1. In the Azure portal open the API web app, then **Development Tools > Advanced Tools > Go**. A new page opens (Kudu). Open its
   file manager and go to `/home/recipevault-backups`.
2. Download the newest file that is called `recipevault-<date>T<time>Z.rvbackup`. If recipes were lost by mistake, the newest may already
   be without them: take the last one from before. The time in the name is UTC. A name can also end in `Z-2.rvbackup`, when the
   name without the number was taken. It is a backup like the others.
3. Put it into `recipevault-backup`, the folder in your user folder that holds the key.

**Now do step 2, always, before anything else.** A download that was cut off looks just like a backup.

### 2. Check it

Type these three lines, with the name of your file in the first. Keep this window open: step 4 uses the first two again.

```powershell
$backup = "$HOME\recipevault-backup\recipevault-<date>T<time>Z.rvbackup"
$key = "$HOME\recipevault-backup\recipevault-backup-key.pem"
dotnet run --project server/tools/RecipeVault.Restore -- check --file $backup --key $key
```

It asks for the passphrase, says when the backup was made and how much is in it, and has to end with
`The backup is whole and unchanged.` It changes nothing.

| It says | What to do |
| --- | --- |
| `The end of the backup is missing.`, or that it is damaged | Download it again. If that does not help, take the next older file |
| `The private key does not open` | The passphrase is wrong, or `$key` names another file |
| `The backup was made for another key pair.` | `$key` names another key than the one whose public half was in `Backup__PublicKey` on that day |
| `A file cannot be read or written` | The name in `$backup` or `$key` is not right. `dir "$HOME\recipevault-backup"` shows the names |

### 3. Make an empty database

The tool only restores into a database that is set up and empty. It never writes over anything, so the damaged one
stays as it is.

1. **Create it.** In [Neon's console](https://neon.com/docs/manage/databases) open the project and the branch, then **Databases > Add
   database**. Give it a new name, such as `recipevault2`, and as its owner take the one that the old database has. If the old project
   does not work any more, make a new project.
2. **Open the SQL Editor and choose the new database** at its top. Check that it is the new one each time you run something there: the old
   one is in the same list.
3. **Run `schema.sql`.** Both files are in the repository's folder `server\src\RecipeVault.Infrastructure\Postgres\Sql`. Open it with Notepad, copy
   all of it, paste it into the editor and run it.
4. **Run `app-role.sql`** in the same way. Three warnings, `no privileges could be revoked for "lo_creat"`, `"lo_create"` and
   `"lo_from_bytea"`, are expected and do no harm: only a superuser can do that part, and on Neon you are none. An *error* is
   something else. Then nothing was changed; read what it says, mend that and run the file again.
5. **Only in a new project,** give the app's role a password, a new one of 40 letters and digits. In the old project it
   keeps the one it has.

   ```sql
   ALTER ROLE recipevault_app LOGIN PASSWORD '<new password>';
   ```

   The editor keeps what you ran in its history, where anybody with your Neon account can read it. [Neon's **Reset password**](NEON-SETUP.md#give-the-role-its-password)
   avoids that, but was not tried for this role.
6. **Check:**

   ```sql
   SELECT count(*) AS documents, has_table_privilege('recipevault_app', 'recipevault.documents', 'INSERT') AS app_may_write
   FROM recipevault.documents;
   ```

   It has to answer `0` and `true` (or `t`). If it says that `recipevault.documents` does not exist, 3 was run on another database.

### 4. Restore

1. **Stop the API web app,** so that nobody writes meanwhile: in the Azure portal, **Overview > Stop**. The site does not work until
   step 6.
2. **Have the connection string of the new database ready,** but write it down nowhere, not even in a text window that you do not save: an editor can
   keep unsaved text on the disk. Put it together in the Azure portal, where it lives anyway: on the API web app, open `Postgres__ConnectionString` under **Settings > Environment variables > App
   settings**, change the value there, and leave the dialog open: you copy the line in point 3. In the same project only the name after
   `Database=` changes. In a new project `Host` and `Password` change too: keep the new password in your password manager until step 6 is done, and then
   delete it there. The role stays `recipevault_app`, the app's own, and not the database's owner: so you find out now whether the app
   will get in. *This way through the portal was not tried.* It is one line, in this form (everything in this one is invented):

   ```text
   Host=ep-example-name-123456.eu-central-1.aws.neon.tech;Database=recipevault2;Username=recipevault_app;Password=<password>;SSL Mode=VerifyFull;Channel Binding=Require
   ```

   `Host` is the direct address: in Neon's **Connect** window switch **Connection pooling** off, and take the part after `@` and before the next
   `/`. There must be no `-pooler` in it. The `postgresql://...` line that Neon shows is not accepted as it is.
3. **Restore,** in the window from step 2:

   ```powershell
   dotnet run --project server/tools/RecipeVault.Restore -- restore --file $backup --key $key
   ```

   It asks for the passphrase first. Only when it then asks for the connection string, copy the whole line from the open dialog and paste it: copied
   earlier, it would be replaced on the clipboard if you also copy the passphrase. It shows nothing of either, and takes neither in the command,
   because commands stay in the shell's history. Then close the dialog without **Apply**, and [clear the clipboard](NEON-SETUP.md#keep-the-secrets-secret).
4. **Read what it shows** after `The backup is whole and unchanged. It would go into:`, the `server` and the `database`. If that is the new database, type
   `yes`. With any other answer it says `The answer was not yes. Nothing was restored.` It asks this every time, also when you gave it
   the connection string in a file with `--connection-file`.
5. **Wait for** `Restored, and compared with the backup: every document is there, unchanged.` All of the backup goes in or none of it. To stop
   it before that, press Ctrl+C.

If it ends with one of these, nothing was restored, except perhaps with the last one:

| It says | What to do |
| --- | --- |
| `The database holds documents.` | It is not the empty one. Look at the name after `Database=` |
| `The database has not been set up.` | Do step 3 on the database that you named |
| `The database is full.` | The backup does not fit in there. Look in Neon's console how much room the project has left |
| `The database refused: SQLSTATE <code>.` | With `28P01` the password or the role is wrong. Any other code is in [PostgreSQL's list](https://www.postgresql.org/docs/18/errcodes-appendix.html) |
| `The database cannot be reached, or the connection was lost` | Look at `Host` and at your internet. Neon may also have been asleep: try once more |
| `Postgres:ConnectionString cannot be read.` | The form is wrong: compare it with the line above |
| `What was restored is not what is in the backup, so it was undone.` | Try once more. If it says so again, take the next older backup |
| `Stopped. Nothing was restored.` | You pressed Ctrl+C. Run the command again when you are ready |
| `The connection was lost at the very end. The restore may have been done, or not.` | Run the same command again. If it then says `The database holds documents.`, the restore was done. Otherwise it is done now |

A line that starts with `Warning:` comes after the restore and does not undo it:

| It says | What it means |
| --- | --- |
| `Warning: this server works out another fingerprint` | Nothing is missing. You need not do anything |
| `Warning: something else has changed the database since.` | Somebody is already writing there. Check that the API is stopped, and that this is the new database |
| `Warning: the database could not be asked once more afterwards` | The connection was lost after the restore was done. Go on with step 5 |

### 5. Repeat the deletions by hand

The API stays stopped. Everything here is run in the SQL Editor.

**Find out what came back,** if the old database can still be read. Two statements do it. Nothing has to be stored in a file.

1. In the **old** database:

   ```sql
   SELECT count(*) AS how_many, string_agg(mark, ',') AS list
   FROM (SELECT left(md5(partition || '/' || id), 12) AS mark FROM recipevault.documents
         WHERE doc_type IN ('recipe', 'photo', 'share-lookup', 'user-document', 'deleted-recipe', 'publication', 'publication-photo')
         UNION
         SELECT left(md5('has recipes/' || partition), 12) FROM recipevault.documents WHERE doc_type = 'recipe') marks;
   ```

   It answers with one number and one long text. Write the number down and copy the whole text.
2. In the **new** database, with that text in the place of `<list>`:

   ```sql
   WITH old AS (SELECT DISTINCT found[1] AS mark FROM regexp_matches('<list>', '[0-9a-f]{12}', 'g') AS found),
   back AS (
       SELECT coalesce(nullif(substring(body FROM '"ownerId":"([^"]+)"'), ''), partition) AS user_id, doc_type
       FROM recipevault.documents
       WHERE doc_type IN ('recipe', 'photo', 'share-lookup', 'user-document', 'deleted-recipe', 'publication', 'publication-photo')
         AND left(md5(partition || '/' || id), 12) NOT IN (SELECT mark FROM old))
   SELECT user_id, doc_type AS what, count(*) AS came_back,
       CASE WHEN left(md5('has recipes/' || user_id), 12) IN (SELECT mark FROM old) THEN 'yes' ELSE 'no' END AS has_recipes_in_old_database,
       (SELECT count(*) FROM old) AS how_many_pasted
   FROM back GROUP BY user_id, doc_type ORDER BY user_id, doc_type;
   ```

   `how_many_pasted` has to be the number from 1. If it is smaller, the text was not copied whole, and the list is wrong. No
   lines at all: nothing came back.

Each line is a user's ID, what came back and how many: `recipe`, `photo`, `share-lookup` (a shared link), `user-document` (the meal plan or the
shopping list), `deleted-recipe` (one in **Recently deleted**), `publication` and `publication-photo` (a public recipe and its picture).

The list holds what users deleted **and** what the accident lost; nothing in it says which is which, so you have to
decide. With `no` under `has_recipes_in_old_database`, and recipes that came back, the user most likely used **Delete My Data**. That is no
proof if the accident took all recipes of somebody.

**If the old database cannot be read,** go by what you know: requests by email, and links you were told about. A user's ID is the
**Object ID** of their account in the [Microsoft Entra admin center](setup.md#delete-a-users-sign-in-account).

**Delete everything of one user.** This cannot be undone in this database. Put the ID in the place of `<user id>`, without spaces:

```sql
DELETE FROM recipevault.documents d
USING (SELECT '<user id>' AS id) u
WHERE d.partition = u.id
   OR ((d.partition = 'public:recipes' OR d.partition LIKE 'share:%')
       AND (strpos(d.body, '"ownerId":"' || u.id || '"') > 0
            OR d.id IN (SELECT p.id || '-photo' FROM recipevault.documents p
                        WHERE p.partition = 'public:recipes'
                          AND strpos(p.body, '"ownerId":"' || u.id || '"') > 0)));
```

It deletes what **Delete My Data** in the app does with everything chosen: recipes, pictures, **Recently deleted**, meal plan,
shopping list, shared links and public recipes. All of it goes at once or none, so no order has to be kept. It also deletes the note that the
user got the sample recipes, which the app keeps: if they ever sign in again, they get the samples again. Do not shorten it to the first condition: shared links and public
recipes are stored apart from the user's own data, and would stay, with the user's ID, and go into every later backup.

Then check, with the ID in both places. It has to answer `0`:

```sql
SELECT count(*) AS left_over FROM recipevault.documents
WHERE partition = '<user id>' OR strpos(body, '"<user id>"') > 0;
```

If the `DELETE` said that it deleted 0 rows, the ID is not right, and the check says `0` too.

**Single recipes or links:** let the user do it in the app after step 6, so that the picture and the link go with the recipe.
Tell the users that what they deleted since the date of the backup is back.

**Shared links:** set `Sharing__Enabled` to `false` on the API web app before step 6, until that is done. Links you
took down yourself stay down: `Sharing__BlockedLinks` is a setting, not in the database.

What was created or changed since the backup is not in it, and is lost unless the old database still has it.

### 6. Let the app use it

1. Change `Postgres__ConnectionString` on the API web app in the same way as in step 4, and apply it this time. Then start the web app: **Overview > Start**.
2. `https://<API address>/api/health` has to show `"storage":"postgres"` and `"status":"ok"`, two minutes later too. Sign in and look at a few recipes. If it says
   `unavailable`, or there is no answer after two minutes, compare the setting with the line once more.
3. **Delete the old database** in Neon's console (**Databases**, the delete icon) as soon as you need nothing from it any more, and do not put it off: what users deleted is
   still in there, and nothing ever deletes it by itself. Look twice at the name: this cannot be undone.
4. Clear the clipboard once more, if the password or the connection string was in it. In a new project, also delete the password from your password manager now.

### After every change you make outside the app

**Restart the API** (**Overview > Restart**) after every `DELETE`, `UPDATE` or other change of your own in a database that the app is
using. It keeps the public recipes in memory for up to 12 hours and the list of shared links for up to 24, and cannot know that somebody
else changed them: a deleted public recipe would still be shown. A new value in an app setting restarts the API by itself.

### Copies on your PC

The app deletes its own old backups. It cannot reach your copies, and what users deleted is in them for as long as
you keep them. So once a month:

```powershell
dotnet run --project server/tools/RecipeVault.Restore -- tidy --folder "$HOME\recipevault-backup"
```

It lists the backups older than 30 days, and the newest, which stays whatever its age. It says of that one `It is complete.`: no part is
missing. Only [`check`](#2-check-it) can tell whether it is also unchanged, so run that on it first. Then type `yes`, and the old ones are deleted. Replace
the newest with a newer copy now and then.

It goes by what is in the file, and does not empty a recycle bin, a cloud folder's history or other backups of your PC. It names or counts what
it did not delete, and you have to look at those yourself, because what users deleted can be in them too:

| It says | What to do |
| --- | --- |
| `Left alone: <number> files that are named like a backup but are none, or are damaged or cut off.` | Most likely a download that was cut off. Find it with `check`, and delete it |
| `Left alone, because it could not be opened (<type>):` and a name | Close the program that uses the file, and run `tidy` again |
| `Left alone: <number> backups that say they were made later than now.` | Look whether the clock of your PC is right. If it is, the server's was ahead; delete the file by hand when it is old enough |
| `Not deleted (<type>):` and a name | The file is in use or write-protected. Mend that and run `tidy` again |
| `Nothing to delete:` | All is well, if none of the lines above came before it |
