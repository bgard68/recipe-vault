# Deploying RecipeVault to Azure

This guide sets up RecipeVault in your own Azure subscription and GitHub repository. The scripts in [`scripts/`](../scripts) do almost all of it. They discover every value at run time, are safe to re-run, and write nothing sensitive to the repository.

Everything goes into **one resource group**, the External ID tenant's resource included. The default is `rg-recipevaultapp` in `centralus`.

## Contents

1. [Prerequisites](#prerequisites)
2. [Run it](#run-it)
3. [First-time tenant admin](#first-time-tenant-admin)
4. [After setup: deploy the app](#after-setup-deploy-the-app)
5. [Shared links: settings and takedown](#shared-links-settings-and-takedown)
6. [Public recipes](#public-recipes)
7. [Delete a user's sign-in account](#delete-a-users-sign-in-account)
8. [Choose the database](#choose-the-database)
9. [Troubleshooting](#troubleshooting)
10. [Manual steps (what the scripts do)](#manual-steps-what-the-scripts-do)
11. [Run the Cosmos DB tests](#run-the-cosmos-db-tests)
12. [Cost](#cost)
13. [Tear down](#tear-down)

## Prerequisites

1. **PowerShell 7**, with the Microsoft Graph module:
   ```powershell
   Install-Module Microsoft.Graph.Authentication -Scope CurrentUser
   ```
   To set up PostgreSQL with a script, it has to run on .NET 11, as 7.7.1 does, and you need the .NET 11 SDK too.
2. **Azure CLI**, signed in to the tenant that holds your subscription:
   ```powershell
   az login
   ```
3. **GitHub CLI**, signed in with access to this repository:
   ```powershell
   gh auth login
   ```

You need to be an admin of the repository: the script creates its **`production` environment**, which only `main` may deploy to, when there is none. One that exists is left as it is, with a warning if its rules let every branch deploy, or name anything other than `main`. Adding yourself there as a **required reviewer** (**Settings > Environments**) is optional: it makes every deploy wait for your approval.

## Run it

One command runs the whole setup:

```powershell
./scripts/setup-all.ps1 -TenantSubdomain <sub-domain>
```

> **Before you provision: Cosmos DB backup changes one way.** `infra/main.bicep` gives the Cosmos DB account **continuous backup** (point-in-time restore to any moment in the last 7 days). A new account starts that way. On an account that **already exists** with the default periodic backup, provisioning **migrates it to continuous, and that cannot be undone** - the account can never go back to periodic backup. If you do not want that, remove the `backupPolicy` block from `infra/main.bicep` before running `setup-all.ps1` or `provision-azure.ps1`. An installation that starts on PostgreSQL and has no Cosmos DB account gets none, so this note does not concern it.
>
> The account also gets a **delete lock** (`cosmos-cannot-delete`), so it, its database and its container cannot be deleted - by mistake or by `az group delete` - until the lock is removed. See [Tear down](#tear-down).

The sub-domain becomes `<sub-domain>.onmicrosoft.com`. Choose it carefully:

- It is **permanent**.
- It must be **globally unique** across Microsoft Entra.
- Letters and digits only, up to 26 characters.

> **Signing in with a personal Microsoft account (for example Gmail-based)?** Then the tenant needs its own admin account before step 2, so run the setup in two parts:
>
> 1. Create only the tenant:
>    ```powershell
>    ./scripts/new-entra-tenant.ps1 -TenantSubdomain <sub-domain>
>    ```
> 2. Follow [First-time tenant admin](#first-time-tenant-admin).
> 3. Run the rest with the same sub-domain, which finds the tenant:
>    ```powershell
>    ./scripts/setup-all.ps1 -TenantSubdomain <sub-domain> -UseDeviceCode
>    ```

### What it runs

The script runs four steps in order, passing each one's results to the next:

| Step | Script | What it does |
| --- | --- | --- |
| 1 | `new-entra-tenant.ps1` | Creates the External ID tenant by deploying `infra/entra-tenant.bicep`. |
| 2 | `setup-entra.ps1` | Creates the app registration, API scope, admin consent and user flow in that tenant, and writes the `VITE_ENTRA_*` values into the git-ignored `.env`. It registers no sign-in redirect yet; step 4 adds the site's. |
| 3 | `provision-azure.ps1` | Deploys `infra/main.bicep` and sets the GitHub variables and `production` secrets. With `-Database Postgres` on a new installation, it also makes the table and the app's role in your database at Neon. |
| 4 | `setup-entra.ps1` | Runs again to add the deployed site's address as a sign-in redirect. |

Steps 2 and 4 open a sign-in to the new tenant. With `-Deploy`, the script then also starts the CI workflow that [deploys the app](#after-setup-deploy-the-app).

### What is left for you

No value has to be copied from one place to another. These steps stay with a person:

| Step | Why no script does it |
| --- | --- |
| Install PowerShell 7, the Azure and GitHub CLIs and the Graph module; `az login`, `gh auth login` and the tenant sign-in | Your own sign-ins and your own computer |
| Choose the tenant's sub-domain | It is permanent |
| [First-time tenant admin](#first-time-tenant-admin), with its password and authenticator app | Credentials that only you may hold |
| With PostgreSQL: the Neon account, a project and a database, pasting one line from Neon's **Connect** window, and a passphrase for the backups | Your own account and your own secret. A key that could create projects would be one more secret with power over that account, so no script asks for one |
| Free (F1) App Service quota, if your subscription has none in the region | A request that Microsoft decides |
| Approve a deploy, if you set a required reviewer | That is its purpose |
| Choose the addresses for [sharing reports](#shared-links-settings-and-takedown) and alerts | Personal. Passed with `-SharingReportEmail` and `-AlertEmail` |
| The owner's first sign-in to the site, then [`-SetPublishingOwner`](#public-recipes) with your confirmation | The account does not exist before, and a wrong one could publish in your name |
| Read and change the [privacy and terms pages, and link them on the sign-in page](#7-set-the-privacy-and-terms-links) | Statements that you make. Graph can set the links, but that needs the right to change the tenant's sign-in page |
| [Harden a public repository](#6-harden-a-public-repository) | Once per repository, and it changes who may do what there. GitHub's API can do it, but no script here does |
| [Uptime monitor](#8-set-up-the-uptime-monitor) | An account at another company |
| [Budget alerts](#cost) | They need your address. Azure can create them from a template, but this one does not |
| `-EnableMonitoring` | It costs money, so it stays off unless you ask |

### Useful options

- **Re-run after a failure:** fix the cause, then run the same command again. It finds the tenant it created, and every step is safe to repeat. `-TenantId <tenant-id>` in place of the sub-domain uses a tenant that is not in the resource group.
- **PostgreSQL from the start:** `-Database Postgres` (*not tried against real Azure or Neon*). Do [parts 1 and 2 of NEON-SETUP.md](NEON-SETUP.md#1-what-you-need) first. An API that is there keeps the database it uses: naming the other one stops the script.
- **Sharing and public recipes:** `-SharingReportEmail <address>` turns [sharing](#shared-links-settings-and-takedown) on, and `-SetPublishingOwner` sets [who may make recipes public](#public-recipes).
- **Preview:** `-WhatIf` previews only the first step that would change something, because each later step needs what the one before it creates.
- **Different resource group or region:** `-ResourceGroup <name>` and `-Location <region>`. The region must offer Static Web Apps, and it applies only when the group is created.
- **Monitoring and alerts (off by default, to keep the app at $0):** `-EnableMonitoring` deploys Application Insights, an availability test that calls `GET /api/health` every 15 minutes from one location, and alert rules for that test failing and for more than 5 server errors (HTTP 5xx) in 15 minutes. Add `-AlertEmail <address>` to have the alerts emailed; without it they show only in the Azure portal. The address is passed to the deployment through an environment variable and never written to a file in the repository. Without `-EnableMonitoring` there are no Azure alerts; [set up the free uptime monitor](#8-set-up-the-uptime-monitor) instead. For the cost, see [Cost](#cost). Before turning it on, update the privacy page, which says it is off (see [Set the privacy and terms links](#7-set-the-privacy-and-terms-links)).
- **Sign in from the local dev server (off by default):** `setup-all.ps1` does not register `http://localhost:5173`, and has no option for it. To allow it, run `./scripts/setup-entra.ps1 -TenantId <tenant-id> -IncludeLocalhostRedirect`. The live site uses the same app registration, so with a localhost address registered, sign-in results can also be sent to whatever listens on that port of the user's own computer. Leaving the switch out later does not remove an address already registered: the script lists it and leaves it. To remove it, go to the Entra admin center, in the external tenant: **App registrations > RecipeVault > Authentication > Redirect URI configuration > Single-page application**, delete the localhost address and save.
- **Sign-in window does not appear:** `-UseDeviceCode`. See [The sign-in window never appears](#the-sign-in-window-never-appears).

### What setup stores, and where

Nothing setup produces goes into a tracked file. This guide and the scripts use placeholders
such as `<sub-domain>`, `<tenant-id>` and `<client-id>` only; the real values are discovered at
run time.

| Value | Sensitive? | Where it goes |
| --- | --- | --- |
| Tenant id, client id, authority, API scope | No: public identifiers, visible in the browser | The git-ignored `.env` (the script refuses to write it unless git ignores it), GitHub repository variables, and the API's app settings |
| API web app name and URL | No | GitHub repository variables |
| Azure client, tenant and subscription ids for deploys | No: identifiers, but kept as secrets because the workflows read them from there | Secrets on the `production` environment |
| PostgreSQL connection string (only if the API has one, as the live app does) | **Yes**: it holds the password | The API's app settings, where a script or [you](#choose-the-database) put it, and an environment variable during a deployment; never a file, never printed |
| Private key for the app's backups (only if a script makes it, for PostgreSQL) | **Yes**, and locked with your passphrase | A file in the folder `recipevault-backup` in your user folder, outside the repository. The passphrase is stored nowhere |
| Static Web Apps deployment token | **Yes** | A `production` environment secret, passed from `az` to `gh` in memory (with `--body`) and never written to disk or printed. It is briefly visible in this machine's process list while `gh` runs |
| Alert email address | Personal | An environment variable for the deployment only; never a file |
| Report address for shared recipes (optional) | Personal, but shown to anyone who opens a shared link | The API's app settings, and an environment variable during a deployment; never a file |
| User ID of the account that may make recipes public (optional) | Personal | The API's app settings, and an environment variable during a deployment. Shown once in the terminal for you to compare; never a file |
| That account's email address | Personal | Nowhere: the script asks for it, and sends it only to Microsoft Graph, to find the account |
| Tenant admin password | **Yes** | Nowhere: you type it into Microsoft's sign-in page |

There is no client secret, certificate or Cosmos DB key to store: sign-in uses
PKCE, the API reaches Cosmos DB with its managed identity, and deploys sign in to Azure with
GitHub OIDC. PostgreSQL on Neon is the exception: it needs a stored password. Never paste a real tenant id, client id, domain or email into an issue, a commit or
these docs.

## First-time tenant admin

Do this once, after the tenant exists and **before** `setup-entra.ps1` runs (step 2). The script's sign-in times out after about 120 seconds of inactivity, which is not enough time to set up an account from scratch.

### Why it is needed

If the tenant was created by a **personal Microsoft account** (for example one based on a Gmail address), Microsoft's device-code sign-in rejects that account in the External ID tenant. You need an admin account that belongs to the tenant itself.

### Create the admin account

1. Go to [entra.microsoft.com](https://entra.microsoft.com).
2. Click the **gear icon > Directories + subscriptions**, and **Switch** to the new tenant.
3. Go to **Users > All users > New user > Create new user**.
4. Set the **User principal name** to `setupadmin`.
5. Leave **Auto-generate password** on, and copy the password.
6. On the **Assignments** tab, choose **Add role > Global Administrator**.
7. Click **Review + create > Create**.

### Sign in once as that account

1. Open a **private browser window** and go to [entra.microsoft.com](https://entra.microsoft.com).
2. Sign in as `setupadmin@<sub-domain>.onmicrosoft.com` with the copied password.
3. Set a new password when asked.
4. Set up **Microsoft Authenticator** when asked: in the app, add a **Work or school account > Scan QR code**. If the scan fails, use **Or enter code manually**.

Keep that private window open: you will use it for the script's sign-in.

### Afterwards

You can delete the `setupadmin` account once setup is done. Later runs of `setup-entra.ps1` (for example to add a redirect URI) need a tenant admin, so you would have to create one again.

## After setup: deploy the app

The scripts set up Azure and GitHub but deploy the code only if you ask: `setup-all.ps1 -Deploy` starts the run below, and without it the script ends by printing the command. To do it by hand:

1. In the GitHub repository, go to **Actions**.
2. Choose **CI**, then **Run workflow** on `main`, with **deploy** set to `both`. It runs every check first, then deploys the API and the web app.
3. If you added a required reviewer, the run waits: click **Review deployments**, tick **production**, and click **Approve and deploy**.

After that, each push to `main` runs CI once, and CI deploys only the part whose code changed, after its checks pass for that commit: API changes deploy the API, frontend changes deploy the web app, and documentation changes run only the secret scan. When both parts changed, the API deploys first, and the web app only if that deploy succeeds. "Changed" is counted from the last successful CI push run on `main`, so a push whose run failed is deployed by the next green one. See [The workflows](#the-workflows).

**To redeploy** (for example after changing an Azure setting), run **CI** on `main` again with **deploy** set to `api`, `web` or `both`. Re-running an earlier run is not a redeploy:

- Re-running the newest successful run deploys at most the parts its own push changed, and possibly nothing.
- Re-running an older run, once a newer commit has passed CI, fails on purpose at its deploy step, because it would put older code over newer code (`scripts/deploy-guard.py`, run by each deploy workflow right before it deploys). Nothing is lost: a failed run never counts as the base, so the next push still deploys its changes.
- A manual run is never the base the next push counts from; only push runs are. At worst the next push redeploys a part the manual run already deployed; it never misses one.
- Manual runs queue with pushes, one at a time. A manual run still waiting when a newer push arrives is cancelled; start it again when that run finishes.

### Move the API to another .NET version

The web app's `linuxFxVersion` setting names the .NET version App Service starts the API with, and a build made for another version cannot start there. So the API deploy compares the two first (`scripts/runtime-guard.py`) and fails, with nothing deployed and the running API untouched, if they differ. To move to a new version (*these steps are not rehearsed on the live app*):

1. Change `TargetFramework` in `server/Directory.Build.props`, the SDK in `server/global.json` and `linuxFxVersion` in `infra/main.bicep` together, and push. The API deploy stops with a message naming both versions.
2. Change the setting on the web app, in Git Bash or Azure Cloud Shell (in PowerShell on Windows, the `|` in the value can be taken as a pipe). `az webapp list-runtimes --os linux` lists the versions, written with `:` where the setting has `|`; .NET 11 is `dotnet|11`, and earlier versions look like `DOTNETCORE|10.0`:
   ```bash
   az webapp config set --name <webAppName> --resource-group rg-recipevaultapp --linux-fx-version 'dotnet|11'
   ```
3. At once, choose **Re-run failed jobs** on that CI run. The API is down from step 2 until this deploy finishes, because the old build cannot start on the new version.

### Undo a bad deploy

**Never take the API back to a version from before Recently deleted, once that feature has been switched on.** An older API does not know the copies it keeps of deleted recipes, so **Delete My Data** there would leave them stored for up to 30 days, although the user asked for everything to be erased. Do this instead: [switch Recently deleted off](#recently-deleted-first-release-and-off-switch), leave the version live, and correct the fault with a new push.

**After a move to PostgreSQL, never take the API back to a version from before the setting `Database__Provider` either.** It does not know PostgreSQL and would quietly go on with the old data in Cosmos DB ([the move](#move-to-postgresql-the-safe-order)).

*Not rehearsed on the live app: worked out from the workflows. Step 1, without the push, was tried in a copy of the repository.*

1. Find the last good commit with `git log --oneline`. Undo everything after it on `main`, and push:
   ```powershell
   git revert --no-edit <last-good-commit>..HEAD
   git push
   ```
   Do not revert only the bad commit if others came after it. On 23 December 2026 that conflicted in 10 files for one release and in 28 for another, while undoing everything after the last good commit gave exactly that commit's files. Good work undone this way can be brought back later by reverting its revert.
2. Wait for that push's CI run to finish, and look at whether its deploy jobs ran or were skipped.
3. If the part you need was skipped, run **CI** on `main` by hand with **deploy** set to `api`, `web` or `both`.

The manual run may be needed because changes are counted from the last successful CI push run on `main` (the `changes` job in `ci.yml`). If the bad push's run succeeded, the revert counts as a change and deploys by itself. If its run failed, for example at the check after the deploy, that run is not the base: the base is the good commit before it, the revert makes the code the same as that base, and CI sees nothing to deploy while the bad version may still be live.

**Shared links you took down can open again.** An API build from before `Sharing__BlockedLinks` existed ignores that setting. Before going back that far, [pause sharing](#take-down-a-reported-link).

A revert undoes code only. For recipes that a bad deploy damaged, see [RESTORE.md](RESTORE.md).

### Recently deleted: first release and off switch

*Not rehearsed on the live app. The commands have not been run.*

The API keeps a deleted recipe for 30 days, so that its user can put it back. The app setting `DeletedRecipes__Enabled` on the API web app switches this. Missing or `true` is on; anything else is off. Changing it restarts the API.

**To switch it off:**

```powershell
. {
  $rg = "rg-recipevaultapp"
  $app = $null
  $found = @(az webapp list --resource-group $rg --query "[].name" --output tsv)
  if ($found.Count -ne 1) { throw "Expected one web app in $rg, found $($found.Count). Nothing was changed." }
  $app = $found[0]
  az webapp config appsettings set --resource-group $rg --name $app --settings DeletedRecipes__Enabled=false --output none
}
```

Then check it, in the same PowerShell window:

```powershell
az webapp config appsettings list --resource-group $rg --name $app --query "[?name=='DeletedRecipes__Enabled'].value" --output tsv
```

**It must print exactly `false`.** If it prints anything else, nothing or an error, it is not known to be off.

While it is off, the current web app cannot delete a recipe, and a tab that was open from before the feature deletes for good. Recipes kept already can still be put back or removed. Nothing stored is changed.

**The first release that has the feature** goes out switched off, so that the version that can erase the kept copies is live before the first copy is made:

1. **Before the push,** switch it off and check it with the commands above. **Do not push unless the check prints exactly `false`.** The older API ignores the setting.
2. Push. CI deploys the API, then the web app.
3. **Check the new version, still switched off:**
   - Run the check above again. Only if it still prints exactly `false` can you rely on going back, at the end of this step.
   - Ask the API for its health, with the API's host name for `<api-host>`:
     ```powershell
     curl.exe -i "https://<api-host>/api/health"
     git fetch origin
     git rev-parse origin/main
     ```
     Compare: the first line says `200`, `X-Build` is the same commit as the last command prints, `X-Store-Check` is `ok`, and the text has `"status":"ok"`. Another `X-Build` means that the new version is not live yet, or that `main` has a newer commit that did not deploy the API.
   - Sign in to the site and open **Recently deleted**: it is empty and shows no error.

   If something is wrong and the setting has been `false` all the time, you can still go back to the earlier version, because no copy has been made.
4. **Remove the setting,** in the same window (in a new one, run the commands that switch it off first, for `$rg` and `$app`). This switches the feature on:
   ```powershell
   az webapp config appsettings delete --resource-group $rg --name $app --setting-names DeletedRecipes__Enabled --output none
   ```
5. Delete a recipe and undo it. Delete one that has your own picture and put it back from **Recently deleted**. From here on, the API must not go back behind this version.

**Provisioning again keeps it off or on.** `provision-azure.ps1` reads the live setting, again after its last question, and passes it on; if it is missing, it is written as `true`. A copy of the script from before this release does not know the setting and would remove it, which switches the feature on. If you deploy `infra/main.bicepparam` yourself, set `RV_DELETED_RECIPES_ENABLED` to `false` first to keep it off.

## Shared links: settings and takedown

Users can share a recipe by a link that works without an account ([how it works](ARCHITECTURE.md#sharing-a-recipe-by-link)). **Sharing is off until you set an address for reports.** Every shared page has a "Report this recipe" link, which opens an email to that address with the shared link in it.

**Switch sharing on** with one step: add the app setting `Sharing__ReportEmail` to the API web app. In the Azure portal that is the web app's **Settings > Environment variables > App settings**, or:

```powershell
$rg = "rg-recipevaultapp"
$app = az webapp list --resource-group $rg --query "[0].name" --output tsv
az webapp config appsettings set --resource-group $rg --name $app --settings "Sharing__ReportEmail=<address>" --output none
```

- **Anyone who opens a working shared link can see this address**, and so can every signed-in user, even while sharing is paused, so use one you are willing to make public. Do not write it into a file in the repository.
- **To change it,** run the same command with the new address. **To turn sharing off,** clear it, or set `Sharing__Enabled` to `false`, which keeps the address. Either way the existing links stop, and they work again when sharing is back on.
- An address that is not valid also leaves sharing off. The API still starts, and logs one warning without the address.
- Changing an app setting restarts the API.

*The form of the command was checked against `az ... --help`; it has not been run.*

**Provisioning again keeps the address, a pause and the blocked links.** Every deployment of `infra/main.bicep` sets all three sharing settings. `provision-azure.ps1`, which `setup-all.ps1` also runs, therefore reads the live values, again after its last question, and passes them on; if it cannot read them, it stops before deploying. Do not block a link or pause sharing while the deployment itself runs: it could undo that. If you did, check both settings afterwards. To set another address from there, use `provision-azure.ps1 -SharingReportEmail <address>`; an empty value (`''`) removes it, which turns sharing off. A new address does not end a pause.

**A deployment without the script can change all three.** If you deploy `infra/main.bicepparam` yourself, set these first, to what the API has now:

- `RV_SHARING_REPORT_EMAIL`: the address. Not set or empty, the deployment clears the address and sharing is off.
- `RV_SHARING_ENABLED`: `false` keeps sharing paused. Not set, the deployment ends a pause.
- `RV_SHARING_BLOCKED_LINKS`: the value of `Sharing__BlockedLinks`. **Not set or empty, every link you took down opens again.**

The script passes the values through the same three variables and writes none of them to a file.

These API settings control sharing. As app settings on the web app, write `__` for `:`.

| Setting | Default | What it does |
| --- | --- | --- |
| `Sharing:ReportEmail` | empty | Where reports go, and where signed-in users write about their account or privacy. Empty or not valid: sharing is off, and the account window has no address to show |
| `Sharing:Enabled` | `true` | A pause switch: `false` stops every shared link and refuses new ones. Owners can still turn a link off. Nothing stored is changed. A value that is neither `true` nor `false` also pauses sharing, with a warning in the log |
| `Sharing:BlockedLinks` | empty | Links that were [taken down](#take-down-a-reported-link): SHA-256 hashes of 64 hex characters, separated by commas, at most 100. An entry that is anything else, or more than 100, pauses **all** sharing, with a warning in the log that does not show the value |
| `RateLimiting:SharedPermitsPerMinute` | 30 | Shared links opened a minute from one address |
| `RateLimiting:SharedPermitsPerMinuteInTotal` | 120 | Shared links opened a minute by everyone together |
| `DailyBytes:SharedRefuseMegabytes` | 3 | MB of shared recipes sent to one address per UTC day before it gets a 429 (`SharedCutMegabytes`, 5: a running answer is broken off) |
| `DailyBytes:SharedInTotalRefuseMegabytes` | 30 | The same for everyone together (`SharedInTotalCutMegabytes`, 35) |

Provisioning again keeps the `RateLimiting` and `DailyBytes` settings if you added them: `provision-azure.ps1` reads every app setting of the API, sends back those that the template does not know, and names them. If you deploy `infra/main.bicepparam` yourself, they are removed, and their defaults come back, unless `RV_OTHER_APP_SETTINGS` holds them.

### Take down a reported link

*Not rehearsed. The form of the `az` commands was checked against `az ... --help` (Azure CLI 2.79.0), and the first block was run with a made-up link and a stand-in for `az`; nothing here was run against Azure.*

You need the whole link, which a report email contains unless the sender removed it. It opens the recipe for anyone who has it, so do not put it in a public issue.

**1. Block the link.** Sign in with `az login`, paste this into PowerShell 7 and enter the link when it asks. It adds the link's hash to the ones already blocked and restarts the API. Other links keep working.

```powershell
& {
  $ErrorActionPreference = "Stop" # Windows PowerShell 5.1 cannot run this: stop before saving anything
  $rg = "rg-recipevaultapp"
  $app = az webapp list --resource-group $rg --query "[0].name" --output tsv
  $token = ((Read-Host "Shared link") -split '#share=')[-1].Trim()
  if ($token -notmatch '^[A-Za-z0-9_-]{43}$') { throw "That is not a whole shared link. Nothing was changed." }
  $hash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($token))).ToLowerInvariant()
  $old = az webapp config appsettings list --resource-group $rg --name $app --query "[?name=='Sharing__BlockedLinks'].value" --output tsv
  if ($LASTEXITCODE -ne 0) { throw "Could not read the links blocked so far. Nothing was changed." }
  $all = (@("$old" -split ',') + $hash | ForEach-Object Trim | Where-Object { $_ } | Select-Object -Unique) -join ','
  az webapp config appsettings set --resource-group $rg --name $app --settings "Sharing__BlockedLinks=$all" --output none
}
```

**2. Open the link and check that it no longer works.** The first try can take a minute while the API restarts. Then open a link that you did not block, if you have one: if that is dead too, the list has a bad entry or more than 100, and all sharing is paused until you correct `Sharing__BlockedLinks` in the portal.

**What this does not stop:**

- **The author can still make a new link** to the same recipe. The recipe stays in their account, where it still shows as shared, and you cannot see whose it is without access to the database. Block a new link the same way when it is reported.
- **If the abuse goes on, pause sharing for everyone:**
  ```powershell
  $rg = "rg-recipevaultapp"
  $app = az webapp list --resource-group $rg --query "[0].name" --output tsv
  az webapp config appsettings set --resource-group $rg --name $app --settings Sharing__Enabled=false --output none
  ```
  The same command with `true` ends the pause.
- **Copies** that people already made of the recipe.

**What opens blocked links again:** removing their hashes from `Sharing__BlockedLinks`, a [deployment without the script](#shared-links-settings-and-takedown) that does not pass them on, and going back to an API build from before this setting existed.

## Public recipes

One account may [make its recipes public](ARCHITECTURE.md#public-recipes), for the demo and for new accounts. **Nobody may until you set its user ID.**

1. Sign in to the site once with that account, by email and password. Keep **Account** open: it shows the **User ID**.
2. Signed in with `az login`, run:
   ```powershell
   ./scripts/provision-azure.ps1 -SetPublishingOwner -PublishingOwnerOnly
   ```
   Add `-UseDeviceCode` if the sign-in window does not appear. Sign in to the site's External ID tenant as its [admin](#first-time-tenant-admin).
3. Type the account's email address when asked. The script finds the account and shows when it was created and its User ID.
4. Compare that with the User ID on the site, and type `yes` only if they are the same. If another account is set now, the script asks once more before it replaces it.
5. The script changes this one setting, `Publishing__OwnerUserId` on the API web app, reads it back and deploys nothing. The API restarts. Reload the site: the account now has **Put in the demo** in a recipe's window and the **Manage demo** page.

Without `-PublishingOwnerOnly` the same happens as part of a whole provisioning. With `-WhatIf` the script does not sign in to the tenant or look anything up, because a first sign-in can record a consent there, and the preview keeps the account that is set now. Nothing is changed unless exactly one enabled account signs in with that address, and the setting is not written if somebody else changed it while the script waited for you. `-PublishingOwnerOnly` refuses options that it would not use, such as `-SharingReportEmail`. The address and the ID go into no file, log or deployment history, but PowerShell's own recording holds all that is on screen, so do not run this with `Start-Transcript` on.

**What it may do in the tenant:** it asks Microsoft Graph for `User.Read` and `User.Read.All`, both read-only, and signs out when it is done. The first time, the admin has to agree to the second. That consent stays in the tenant, for the app **Microsoft Graph Command Line Tools**, until you remove it there. Microsoft can also put rights that you agreed to earlier for that app, such as those of `setup-entra.ps1`, in the same sign-in.

**After a recipe is taken out of the demo, a browser may still show the recipe's photo for up to 24 hours,** if it had loaded it before. Recipes already given to an account stay there.

**To turn it off,** run `./scripts/provision-azure.ps1 -ClearPublishingOwner -PublishingOwnerOnly`: the public recipes leave the demo and new accounts get only the built-in samples. Nothing stored is deleted, so setting the account again brings the public recipes back.

An empty setting also brings the app's own recipes back to the demo, those that you replaced or turned off too.

What anyone can read of them is limited per minute and per day ([the limits](ARCHITECTURE.md#failures-and-retries)).

**Provisioning again keeps the setting.** Without either switch, `provision-azure.ps1` reads the live value and passes it on, as it does for [sharing](#shared-links-settings-and-takedown), and never prints it. If you deploy `infra/main.bicepparam` yourself, set `RV_PUBLISHING_OWNER_USER_ID` to the value first: not set or empty, the deployment turns public recipes off.

*Tested with stand-ins for Azure, GitHub and Graph; not run against the real ones.*

## Delete a user's sign-in account

Signed-in users find the address in `Sharing__ReportEmail` in their account window, also while sharing is paused. Without a valid address the window says that there is none.

1. **Check who is asking.** A sender's address can be faked, so write to the address the user signs in with, in a new email, not a reply, and wait for a yes. Also ask whether they have deleted everything in the app: deleting the account does not delete their recipes, and without it they cannot do that themselves.
2. Sign in to the [Microsoft Entra admin center](https://entra.microsoft.com) as at least a User Administrator and, with the **Settings** icon, switch to the external tenant.
3. Go to **Entra ID > Users**, search for that exact email address, because names can repeat, and select the user. Choose **Delete**, then **Yes**.
4. The account can be restored for 30 days under **Users > Deleted users**. To end that at once, select it there and choose **Delete permanently**, which cannot be undone.

*From Microsoft's documentation, not tried here: [customer accounts](https://learn.microsoft.com/en-us/entra/external-id/customers/how-to-manage-customer-accounts), [deleted users](https://learn.microsoft.com/en-us/entra/fundamentals/users-restore).*

## Choose the database

**The live app uses PostgreSQL on Neon, since 1 January 2027. A new installation starts with Cosmos DB, or with PostgreSQL if you say
`-Database Postgres`**, and then needs no Cosmos DB account. [NEON-SETUP.md](NEON-SETUP.md) has both ways to PostgreSQL, by script and by hand. With recipes in
the app, follow [the safe order](#move-to-postgresql-the-safe-order) below.

| App setting on the API | What it does |
| --- | --- |
| `Database__Provider` | `Cosmos` or `Postgres`. Any other value, or one whose own settings are missing, stops the API at start-up; it never goes on with the other database. `LocalFile` is for your own computer only |
| `Postgres__ConnectionString` | A **secret**: `Host=...;Database=...;Username=recipevault_app;Password=...;SSL Mode=VerifyFull;Channel Binding=Require`. On Azure the API does not start with weaker TLS settings. The `postgresql://...` form that Neon shows is not accepted |
| `Backup__PublicKey` | Turns the app's own backups on ([how](RESTORE.md#set-it-up-once)). Not a secret |
| `DatabaseUsage__CallerReadMegabytes` | Only with PostgreSQL, and only if you want another value than 30: how many megabytes one user, or one address that opens shared links, may cause to be read from the database in a day (UTC). After that this one caller can load nothing more until midnight UTC; everybody else goes on. Saving goes on until the next limit, and deleting recipes always. The API counts in memory, so a restart sets the count back to zero. 34 or more stops the API at start-up, unless `DatabaseUsage__CallerSaveMegabytes` is raised too. Provisioning again keeps it |
| `DatabaseUsage__CallerSaveMegabytes` | The same for saving, and 55 if you do not set it: once this much was read for one user in a day, loading and saving together, that user cannot save either until midnight UTC, nor remove a photo. Deleting recipes, **Delete My Data** and turning off links still work. It has to be at least 22 above the setting before it and at least 22 below [`RefusePhotosMegabytes`](DATABASE.md#limits-for-neons-free-plan) (80), or the API does not start. Provisioning keeps it too |
| `DatabaseUsage__SharedMegabytes` | The same for opening shared links, for all visitors together, and 40 if you do not set it: once this much was read for them in a day, nobody can open a shared link until midnight UTC. Signed-in users go on, because this part does not count for their photos and lists. It has to be at least 2 above `DatabaseUsage__CallerReadMegabytes` and not above [`DailyReadMegabytes`](DATABASE.md#limits-for-neons-free-plan) (120), and 31 days of it together with `RefuseListsMegabytes` (100) have to fit in `MonthlyReadMegabytes` (5,000), or the API does not start. Provisioning keeps it too |

Without `Database__Provider` the API uses Cosmos DB when `Cosmos__Endpoint` is set, as it did before the setting existed, and
logs a warning. On Azure it does not start, though, if a PostgreSQL connection is set as well, because it does not
guess which one holds the recipes.

Enter the connection string in the Azure portal (**Settings > Environment variables > App settings**), never in a command, a
file in the repository, a log or a chat. Anyone with the Owner or Contributor role in Azure can read it there, and so can
the GitHub deploy identity.

### Move to PostgreSQL: the safe order

*Done on the live app on 1 January 2027, except step 9, which is due on 1 February 2027.* The steps say how it was done, for the next time.
The copy and the original were compared: all 75 documents were the same. The site was down from 20:10 to 20:18. Those times and that date are
the owner's local ones (US Central): in UTC it was 2 January already, the day on the privacy page. The app stays on Cosmos DB until step 7.
Changing a setting restarts the API.

1. **Deploy the new API, then the web app.** One push does both in that order. The new API goes on with Cosmos DB, and the web
   app then knows PostgreSQL's name.
2. **Set `Database__Provider` to `Cosmos`** by hand, in the portal or with
   `az webapp config appsettings set --name <webAppName> --resource-group rg-recipevaultapp --settings Database__Provider=Cosmos --output none`.
   Provisioning again is not needed for it. Check that `/api/health` says `"storage":"cosmos"` and `X-Store-Check: ok`. A connection
   string set before this stops the API. Later, never provision with a copy of the template or the script from before this
   setting: it would remove the new settings.
3. **Set up an empty database.** With a database made at Neon ([parts 1 and 2](NEON-SETUP.md#1-what-you-need)) and step 2 done, `./scripts/setup-neon.ps1`
   does this step and the next one. It asks for the line from Neon's **Connect** window, and the API stays on Cosmos DB. *Not tried at Neon or in Azure.* By hand: as the user that owns it, run `schema.sql`, then `app-role.sql`
   (`server/src/RecipeVault.Infrastructure/Postgres/Sql`), and give the role a long random password of letters and digits:
   `ALTER ROLE recipevault_app LOGIN PASSWORD '...'`. Your SQL tool may keep what you typed in its history: clear that.
   [NEON-SETUP.md](NEON-SETUP.md#3-the-table-and-the-apps-own-role) goes through it step by step, with a way to keep the password out of that
   history (Neon's **Reset password**; *not tried* for this role).
   [Where to run them, and the three warnings that are expected](RESTORE.md#3-make-an-empty-database).
4. **Set `Postgres__ConnectionString`,** with the database's direct address, not the pooled one (`-pooler` in the host
   name). Nothing else changes yet, because the provider is still `Cosmos`. Set `Backup__PublicKey` too. Check that `/api/health`
   still says `X-Store-Check: ok`.
5. **Publish the new [privacy page and terms](#7-set-the-privacy-and-terms-links), and see them live, before you copy any data.** Publish on the day of the move, or the day before. The owner
   approved the wording on 2027-01-01. If anything in it has to change, show the
   owner again first.
   - The pages need three dates: the day on which the data is copied (step 6), the day 30 days later, and on both pages the day on which you
     publish them. They now say 2 January 2027, 1 February 2027 and 2 January 2027. While a date is open, write a placeholder such as
     `[MOVE-DATE]`: `test/legalPages.test.mjs` fails as long as one is left.
   - Check once more that monitoring is off, and what the page says about Neon and about Microsoft's 7 days.
   - If the data is then copied on another day, correct the first two dates and publish again before you copy.
6. **Stop the web app, then copy the data.** What is saved during the copy is missing afterwards, and the app has no switch that
   stops saves only. So the whole API is down meanwhile, for reading too. Do not push to `main`, merge, deploy or provision until the move is over.
   - Tell the users first. "Delete My Data" and "Stop sharing" have to wait too, and the [uptime monitor](#8-set-up-the-uptime-monitor)
     reports an outage.
   - Stop the API's web app in the portal (**Overview > Stop**).
   - **Prove it:** ask for `/api/health` from outside, twice, a minute apart. No answer may have an `X-Build` header, which only
     the API sends. Then wait 2 minutes for a save that was still on its way.

   The plan was first to take the API's write role on Cosmos DB away instead. That was dropped: the account's
   [delete lock](#tear-down) probably refuses it. *Not tried.*

   The tool runs on your PC, asks for the connection string, and needs
   [read access to Cosmos DB](RESTORE.md#give-yourself-access-to-the-data), which can take some minutes to work, so give it before you stop anything:
   ```powershell
   $env:RECIPEVAULT_COPY_COSMOS_ENDPOINT = "<Cosmos DB endpoint>"
   dotnet run --project server/tools/RecipeVault.DataCopy -- plan --from cosmos --to postgres
   dotnet run --project server/tools/RecipeVault.DataCopy -- copy --from cosmos --to postgres
   dotnet run --project server/tools/RecipeVault.DataCopy -- compare --from cosmos --to postgres
   ```
   Go on only after `No differences.` Any difference stops the move: start the web app again, and it goes on with Cosmos DB as before. The target has to be empty; a copy that was stopped goes on with `--resume`.

   **If the move is called off here,** correct the privacy page and the terms the same day, because they say that the data is at Neon. The owner sees the
   wording first, as in step 5. Also delete what was copied to Neon: delete the new database in Neon's console, and look twice at its name.
7. **Set `Database__Provider` to `Postgres` while the web app is still stopped,** look that it still says Stopped, then start it
   (**Overview > Start**). `/api/health` has to say `X-Store-Check: ok` and `"storage":"postgres"`. From then on every user can save, so
   sign in and look at a few recipes at once. If it is not well, [go back](#go-back-to-cosmos-db).
8. **Check the backups.** `X-Backup` on `/api/health` has to start with `ok`, not `off`, `pending` or `failed`. In this move it did as soon as
   the app was up again. Then run **Actions > Backup alert > Run workflow** once: it has to pass and say how old the newest backup is. From then on
   it [mails you](RESTORE.md#when-the-backup-alert-comes) when backups fail.
9. **Put a reminder in your calendar for 30 days after the move: delete the old Cosmos DB database.** The privacy page names that day
   (1 February 2027), and what users delete after the move is still in there. *Not done yet, and not rehearsed:*
   - It needs the owner's own yes on that day. A yes to the move does not cover it. After it there is no way back to the old data, except
     Microsoft's restore for about 7 days. In [Go back to Cosmos DB](#go-back-to-cosmos-db), the first `compare` and the quick way then no
     longer exist: everything has to be copied back.
   - If the owner says no or wants to wait, correct the date on the page before it is reached.
   - **Delete only the database `RecipeVaultDb`, and keep the Cosmos DB account.** It is the one free-tier account that the subscription can have, and the way
     back needs it: while the API is on PostgreSQL, the script makes no new one. Provisioning again makes a new, empty database in it.
   - **Check before:** `/api/health` says `"storage":"postgres"` and `X-Store-Check: ok`, and `X-Backup` starts with `ok`. Also
     [open a backup](RESTORE.md#2-check-it) with your private key.
   - **Find your own read role on the data,** from the copying. Nobody needs it once the old data is gone, and the lock keeps it from being removed too, so it goes in the same
     go. This only reads, and shows nobody else's roles:
     ```powershell
     $rg = "rg-recipevaultapp"
     $account = az cosmosdb list --resource-group $rg --query "[0].name" --output tsv
     $me = az ad signed-in-user show --query id --output tsv
     az cosmosdb sql role assignment list --resource-group $rg --account-name $account `
       --query "[?principalId=='$me'].{assignment:name, role:roleDefinitionId, scope:scope}" --output json
     ```
     The read role's `role` ends in `000000000001`. Its `assignment` is the ID for the next block.

   > **Stop here without the owner's yes of this very day.** The next block deletes the old data, and after Microsoft's 7 days nobody can bring it back.
   > *Not rehearsed: nobody has run it.*

   Paste it whole, with the ID filled in (`""` if the list was empty). `az` asks before each of the two deletions. The lock
   `cosmos-cannot-delete` covers everything in the account, so it comes off first, and goes back on at the end, also if a deletion failed:
   ```powershell
   & {
     $rg = "rg-recipevaultapp"
     $readRole = "<assignment ID>"
     if ($readRole -like "<*") { throw "Fill in the assignment ID first. Nothing was changed." }
     $accounts = @(az cosmosdb list --resource-group $rg --query "[].name" --output tsv)
     if ($accounts.Count -ne 1) { throw "Expected one Cosmos DB account in $rg, found $($accounts.Count). Nothing was changed." }
     $account = $accounts[0]
     $lock = "--name", "cosmos-cannot-delete", "--resource-group", $rg, "--resource-type", "Microsoft.DocumentDB/databaseAccounts", "--resource", $account
     try {
       az lock delete @lock
       az cosmosdb sql database delete --resource-group $rg --account-name $account --name RecipeVaultDb
       if ($readRole) { az cosmosdb sql role assignment delete --resource-group $rg --account-name $account --role-assignment-id $readRole }
     } finally {
       az lock create @lock --lock-type CanNotDelete --output none
     }
     "Databases left (RecipeVaultDb must not be there):"
     az cosmosdb sql database list --resource-group $rg --account-name $account --query "[].name" --output json
     "Locks (cosmos-cannot-delete must be there):"
     az lock list --resource-group $rg --query "[].name" --output json
   }
   ```
   If the lock is missing in the last list, set it again at once, in the portal or by provisioning. If the database is still listed, it was not deleted. Then open the site and look at a few recipes.

   - Then take the sentences about the old database off the privacy page, with a new effective date. The one about Microsoft's 7 days stays
     until those are over.

From then on, **restart the API after every change you make directly in the database, and after a restore.** Otherwise it can go on
with old public recipes for up to 12 hours and with an old list of shared links for up to 24
([more](RESTORE.md#after-every-change-you-make-outside-the-app)).

Also, **do not take the API back to a version from before `Database__Provider`.** It does not know the setting, and
would quietly use the old data in Cosmos DB.

Provisioning again keeps `Database__Provider`, `Postgres__ConnectionString`, `Backup__PublicKey` and `Cosmos__ContainerId`, and every app setting that the template does not know, which it names.
`provision-azure.ps1` reads them from the live API and sends them back (*not tried on the live app since it does so for all of them*). Three settings and the size of the App Service plan always get the template's value: `Entra__ApiAudience`, `Entra__RequiredScope` and
`Cors__AllowedOrigins__0`. The script warns when one of them is different now. It stops before deploying when:

- it is not clear which database the API uses;
- a Cosmos DB account is there, but no API that says which database it uses, for example because the web app was deleted. That account may hold old
  data only, so say which one: `-Database Postgres` or `-Database Cosmos`;
- the API has `Cosmos__Endpoint`, but the account is gone;
- `.env`, or without one the variables on GitHub, names another sign-in tenant or app than the live API trusts. Only `-EnvFile <file>` changes that on
  purpose, and users then have new accounts without their recipes.

### Go back to Cosmos DB

The Cosmos DB code, template and settings all stay. *Not rehearsed on the live app.*

**Azure has no pause for a Cosmos DB account** (*inferred: none was found in the template's settings or in the pages of Microsoft's that were read*). It need not be paused either: the free tier
covers 1,000 RU/s and 25 GB [for as long as the account exists](https://learn.microsoft.com/azure/cosmos-db/free-tier), and this app's database has 400 RU/s. So an
account that nobody uses, with an empty database or none, should cost nothing (*inferred from that page, not seen on a bill*).

**First stop the web app and prove it,** as in [step 6 of the move](#move-to-postgresql-the-safe-order). Then run `compare` once more, `--from cosmos --to postgres`. In a
new window, set `RECIPEVAULT_COPY_COSMOS_ENDPOINT` again first. Once the app has been in use on PostgreSQL, expect differences: the third case.

**Was the old database already deleted** (planned for 1 February 2027)? Then leave this `compare` out. Provision again first, which makes a new, empty
database (*not tried*), and do not change which database the API uses. Then stop the web app and go on with the third case. This needs the Cosmos DB *account* to be there
still: for an API on PostgreSQL the script makes no new account.

- **It says `No differences.`:** nothing was saved on PostgreSQL. Set `Database__Provider` to `Cosmos`, and start the web app.
- **It ends with an error, or cannot reach a database:** do not switch, and leave the web app stopped. What was saved since the move is only at Neon, so
  wait until it answers, and run `compare` again.
- **It finds differences:** something was saved, and the data has to be copied back first, with the web app still stopped. The tool never writes over data, so it needs a
  **new, empty container** with partition key `/userId`, default TTL `-1` and the same indexing policy. It gets no throughput of its own, because it
  shares the database's 400 RU/s. Your account needs write access to that container only; the
  [reader role on the database](RESTORE.md#give-yourself-access-to-the-data) stays, for the first `compare`. In the repository's folder (*not tried*):
  ```powershell
  $rg = "rg-recipevaultapp"
  $account = "<Cosmos DB account>"
  $new = "<new container name>"
  az cosmosdb sql container create --resource-group $rg --account-name $account --database-name RecipeVaultDb --name $new `
    --partition-key-path /userId --ttl -1 --idx "@infra/cosmos-indexing-policy.json" --output none
  $me = az ad signed-in-user show --query id --output tsv
  az cosmosdb sql role assignment create --resource-group $rg --account-name $account `
    --role-definition-id 00000000-0000-0000-0000-000000000002 --scope "/dbs/RecipeVaultDb/colls/$new" --principal-id $me --output none
  ```
  The role can take some minutes to work. Then run the three commands above, `plan`, `copy` and `compare`, each with `--from postgres --to cosmos --cosmos-container $new`.
  Without the last part, `compare` too would look at the old container, `Recipes`. Only after `No differences.`, set `Cosmos__ContainerId` to that name and `Database__Provider` to `Cosmos`, and start the web app. Pages that are open have to be loaded
  again before they can save. Provisioning again keeps that name: `provision-azure.ps1` reads it from the live API, and stops if it is
  more than letters, digits, `-` and `_`. It neither creates the new container nor deletes the old one, `Recipes`. If you deploy
  `infra/main.bicepparam` yourself, set `RV_COSMOS_CONTAINER_ID` to the name first: not set, the API goes back to the old data in `Recipes`.

Afterwards, whichever way you went back:

1. **Check the API** once it has started. `/api/health` has to say `"storage":"cosmos"` and `X-Store-Check: ok`.
2. **The old backups of PostgreSQL** stay on the API's disk, in `/home/recipevault-backups`. No new ones are made, and `X-Backup` says `off`. The
   app goes on deleting those that reach 30 days, at the first request of a day to `/api/health`. But **the newest one stays for ever**, with
   what users delete from now on still in it, so delete it yourself.
   - *To check:* 30 days after the move, open the folder ([how](RESTORE.md#1-get-the-backup)). One `.rvbackup` file may be left, no more. On a day when the app deleted some, its log says
     `files in the backup folder were too old and are deleted`. `Old backups could not be looked for` means that it could not.
   - *To delete:* when you are sure that you will not go back to PostgreSQL, and 30 days after the move at the latest, delete the whole folder `recipevault-backups` in the same file manager. Nothing else is in
     it, and the app does not miss it. *Unverified, as all of Kudu here.*
   - Delete the copies on your PC too.
3. **Delete the PostgreSQL database** in Neon's console when you need nothing from it any more. Nothing deletes what is in there by itself.
4. **Correct the privacy page and the terms the same day:** where the database is, and which backups there are. The owner sees the wording first, as in
   [step 5 of the move](#move-to-postgresql-the-safe-order).
5. **[Switch the Cosmos DB checks back on](#switch-the-cosmos-db-checks-back-on).**

If the password may have leaked, see [When the database password leaks](ARCHITECTURE.md#when-the-database-password-leaks).

## Troubleshooting

### The sign-in window never appears

In a terminal embedded in another app (VS Code, the Claude app), the Windows sign-in window (WAM) can stay hidden. Setting `Set-MgGraphOption -DisableLoginByWAM $true` did not help.

Use a device code instead:

1. Add `-UseDeviceCode` to the command, for example:
   ```powershell
   ./scripts/setup-all.ps1 -TenantId <tenant-id> -UseDeviceCode
   ```
2. The terminal prints a code. Go to https://login.microsoft.com/device in the **same private window** where you signed in as `setupadmin`.
3. Enter the code, sign in as `setupadmin`, and click **Accept**.

Each run makes a new code, and codes time out, so use the code from the run in front of you.

### `SubscriptionIsOverQuotaForSku`

The deployment fails with this when the subscription's App Service **F1** limit is 0 in that region. Fix it one of two ways:

- Use a region where your subscription has F1 quota, for the **whole** resource group. A resource group's region cannot be changed, so this means a new resource group in that region (`-ResourceGroup <name> -Location <region>`), with everything in it. Do not split the app across two groups.
- Or ask for quota in the current region at https://aka.ms/azure-quota.

### The API log says "the store refused the app's sign-in"

The API could not sign in to its database, and answers 503. What to check if that goes on, by `Database__Provider` (*not rehearsed*):

- **`Cosmos`:** that the web app's system-assigned managed identity is still on. Turning it off and on again makes a new identity, which needs its own Cosmos DB role: run provisioning again.
- **`Postgres`:** the role and password in `Postgres__ConnectionString`. The password may have been changed in the database and not here, or the role may not be allowed to sign in yet (`ALTER ROLE recipevault_app LOGIN PASSWORD '...'`).

## Manual steps (what the scripts do)

You do not need this section if the scripts ran. It documents what they do, for anyone who wants to set things up by hand or check the result.

### 1. Create the External ID tenant

Deploy `infra/entra-tenant.bicep`, a preview resource type (`Microsoft.AzureActiveDirectory/ciamDirectories`), into the resource group. Register the `Microsoft.AzureActiveDirectory` resource provider on the subscription first if needed (free; it only makes the resource type available).

Or create the tenant in the Entra admin center: **Manage tenants > Create > External**.

The tenant's data location and country cannot be changed later. Deleting the tenant is done in the Entra admin center, which may ask you to remove its apps and users first.

### 2. Set up sign-in in the tenant

In the External ID tenant, create:

- **One app registration** that is both the single-page app and the API it calls:
  - **SPA** redirect URIs: each site's redirect bridge page, `<site>/redirect.html`. Add `http://localhost:5173/redirect.html` only if you sign in from the local dev server (see [Useful options](#useful-options)). MSAL 5 returns pop-up sign-in, sign-out and silent renewal there.
  - Application ID URI `api://<client-id>`
  - scope `recipes.access`
  - v2 access tokens
  - **no client secret and no certificate**: the SPA uses PKCE
- Its **service principal**, and **admin consent** for `recipes.access`, `openid` and `offline_access`, so users are not asked to consent.
- A **sign-up and sign-in user flow** (email and password, collecting a display name), linked to the app. Email one-time passcode or Google/social sign-in also work.

The script signs in with the Microsoft Graph PowerShell module because the Azure CLI's Graph token does not carry `EventListener.ReadWrite.All`, which creating a user flow needs.

### 3. Deploy the infrastructure

No secret parameters are needed with Cosmos DB; with PostgreSQL, one is: the connection string. `infra/main.bicep` deploys Cosmos DB (free tier, keys disabled, continuous backup, delete lock), the API on App Service F1 with a managed identity, the Static Web App (Free), the GitHub deploy identity, and (only with `enableMonitoring`, off by default) Application Insights with a health check and alerts.

It also turns off the API web app's session affinity (`clientAffinityEnabled: false`), which App Service has on by default. Affinity adds two `ARRAffinity` cookies to the API's responses; the API runs on one instance and keeps no session, so it needs neither. To check, `curl -sSI https://<api-host>/api/health` should show a `200` and no `Set-Cookie` line.

> **One-way change:** on an existing Cosmos DB account with periodic backup, this deployment migrates it to continuous backup, which cannot be reversed. See the note under [Run it](#run-it).

`infra/main.bicepparam` reads the Entra values from environment variables, so no value is ever written to a file in the repository. The subscription, tenant and region come from your `az login` session and the resource group. Every resource uses the resource group's region, so it must offer Static Web Apps.

```powershell
az login
az group create --name rg-recipevaultapp --location centralus

$env:RV_ENTRA_AUTHORITY = "https://<sub-domain>.ciamlogin.com/<tenant-id>/v2.0"
$env:RV_ENTRA_CLIENT_ID = "<client-id>"
$env:RV_DATABASE_PROVIDER = "<Cosmos or Postgres>" # required: what the API uses now. The live app uses Postgres; the other one would move it
# With Postgres, also set RV_POSTGRES_CONNECTION_STRING to what the API has now, without typing it here: $env:RV_POSTGRES_CONNECTION_STRING = Read-Host -MaskInput
# Optional: $env:RV_BACKUP_PUBLIC_KEY = "<public key>" (the app's backups of PostgreSQL; not set, they stop)
# Optional: $env:RV_COSMOS_CONTAINER_ID = "<container>" (the Cosmos DB container the API uses; not set, it is Recipes, also if it is another one now)
# Optional: $env:RV_ENTRA_API_AUDIENCE = "<api-audience>" (defaults to the client ID)
# Optional: $env:RV_GITHUB_REPOSITORY = "<owner>@<owner-id>/<repo>@<repo-id>" (creates the GitHub deploy identity)
# Optional: $env:RV_ALERT_EMAIL = "<address>" (who the alerts email; never put it in main.bicepparam)
# Optional: $env:RV_ENABLE_MONITORING = "true" (Application Insights, health check and alerts; billed, see Cost)
# Optional: $env:RV_SHARING_REPORT_EMAIL = "<address>" (turns sharing recipes on; not set, sharing is off, also if it is on now; never put it in main.bicepparam)
# Optional: $env:RV_SHARING_ENABLED = "false" (keeps sharing paused; not set, a pause ends)
# Optional: $env:RV_SHARING_BLOCKED_LINKS = "<hashes>" (keeps the links you took down closed; not set, they all open again; never put it in main.bicepparam)
# Optional: $env:RV_DELETED_RECIPES_ENABLED = "false" (keeps Recently deleted switched off; not set, it is on)
# Optional: $env:RV_PUBLISHING_OWNER_USER_ID = "<user-id>" (the account that may make recipes public; not set, public recipes are off, also if they are on now; never put it in main.bicepparam)
# Optional: $env:RV_DEPLOY_COSMOS = "false" (only with PostgreSQL and no Cosmos DB account; not set, one is created or updated)
# Optional: $env:RV_OTHER_APP_SETTINGS = '{"<name>":"<value>"}' (app settings that the template does not know; not set, they are REMOVED. A value can be a secret; never put it in main.bicepparam)
# Optional: $env:RV_STATIC_WEB_APP_NAME = "<name>" (the Static Web App that is there, which is then left as it is; not set, it is created, or sent again without its GitHub link)

az deployment group create `
  --resource-group rg-recipevaultapp `
  --parameters infra/main.bicepparam
```

Leave `repositoryUrl` empty: the workflows deploy the site with its deployment token, and a repository link would need a GitHub token.

### 4. Configure GitHub

**Repository variables** (public, inlined into the browser bundle):

- `VITE_API_BASE_URL` (the `apiUrl` output)
- `VITE_ENTRA_CLIENT_ID`
- `VITE_ENTRA_AUTHORITY`
- `VITE_ENTRA_KNOWN_AUTHORITY`
- `VITE_ENTRA_API_SCOPE`
- `AZURE_WEBAPP_NAME` (the `webAppName` output)

**Secrets on the `production` environment** (not repository secrets, so only jobs that run in that environment, from `main`, can read them):

- `AZURE_STATIC_WEB_APPS_API_TOKEN`
- `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` for an identity with a GitHub federated credential and deploy rights on the web app

Both deploy jobs run under `environment: production`, so they read these without any workflow change. A new deploy secret must also be declared in the deploy workflow that uses it (under `workflow_call`) and passed by name in `ci.yml`. The Static Web Apps deployment token is the one real secret on GitHub; the script passes it from `az` straight into `gh secret set` and never writes it to disk or prints it. The ids are identifiers, stored as secrets only because the workflows read them from there.

**Why the Static Web Apps token is still a stored secret.** The deploy action (`Azure/static-web-apps-deploy`) has no input for an Azure sign-in token, so it cannot use the OIDC deploy identity that the API deploy signs in as. Its only token-free mode, `github_id_token`, works only for a Static Web App linked to the GitHub repository with the "GitHub" deployment authorization policy, which needs a GitHub token on the Azure side (see the `repositoryUrl` note above); the input is not in the pinned version of the action either. Checked 2026-12-21 against the action's `action.yml`: https://github.com/Azure/static-web-apps-deploy/blob/v1/action.yml.

**Rotate the Static Web Apps deployment token** when it may have leaked, or as routine. Resetting it invalidates the old one at once, so web deploys fail until the secret is updated; the live site keeps running. Run in PowerShell, signed in with `az login` and `gh auth login`:

```powershell
$rg   = "rg-recipevaultapp"
$swa  = "<staticWebAppName output>"
$repo = "<owner>/<repo>"
az staticwebapp secrets reset-api-key --name $swa --resource-group $rg --output none
# Held only in a variable, as scripts/provision-azure.ps1 does: never printed or written to disk.
$token = az staticwebapp secrets list --name $swa --resource-group $rg --query properties.apiKey --output tsv
gh secret set AZURE_STATIC_WEB_APPS_API_TOKEN --repo $repo --env production --body $token
Remove-Variable token
```

Re-running `scripts/provision-azure.ps1` also writes the current token into the secret, but it does not reset it.

Then run **CI** on `main` with **deploy** set to `web` to confirm the new token works. The portal route is the site's **Overview > Manage deployment token > Reset token** ([Microsoft docs](https://learn.microsoft.com/azure/static-web-apps/deployment-token-management)).

**Lock the deploy identity to the `production` environment.** This matters most in a public repository. Both deploy jobs run only on a push to `main` or a manual run; nothing deploys from a pull request. Give the identity's federated credential exactly this subject, so a fork, a pull request or another branch cannot obtain Azure access:

```
repo:<owner>@<owner-id>/<repo>@<repo-id>:environment:production
```

GitHub puts the owner's and repository's numeric ids in the subject, so a subject without them is rejected with `AADSTS700213`. Get the ids with `gh api repos/<owner>/<repo> --jq '.owner.id, .id'`. When setting it by hand, use `$env:RV_GITHUB_REPOSITORY = "<owner>@<owner-id>/<repo>@<repo-id>"`.

Grant it only what the deploy needs (Website Contributor on the API web app, not Contributor on the subscription). It uses OIDC, so Azure holds no password or key for it.

### 5. Add the site as a sign-in redirect

Add `<staticWebAppUrl>/redirect.html` as a SPA redirect URI on the app registration (the `staticWebAppUrl` output already starts with `https://`). `staticwebapp.config.json` serves that page with `Cache-Control: no-store` and `X-Frame-Options: SAMEORIGIN` (MSAL's hidden renewal iframe loads it); every other page keeps `DENY`.

### 6. Harden a public repository

In the repository's settings, turn on:

- **Private vulnerability reporting** (`SECURITY.md` relies on it)
- **Secret scanning push protection**
- **Dependabot security updates** (**Settings > Advanced Security > Dependabot security updates > Enable**), so GitHub opens a pull request to fix a vulnerable dependency. On for this repository
- **Approval for workflows from fork pull requests**

And protect `main` with a ruleset (Settings > Rules > Rulesets), as this repository's
"Protect main" does:

- block deleting the branch and force-pushing to it;
- require the checks `Frontend build (Vite)`, `API build & test (.NET)`, `Browser E2E (Playwright)`,
  `API PostgreSQL tests` and `Secret scan (gitleaks)` to pass;
- require CodeQL results with no high or critical security alert and no error.

`API PostgreSQL tests` is skipped for a change to web files only, and GitHub counts a skipped check as passed. It took
the place of `API Cosmos DB tests (emulator, blocking)`, which is required again once you
[switch the Cosmos DB checks back on](#switch-the-cosmos-db-checks-back-on).

The repository admin role is allowed to bypass it, so the owner can still push straight to
`main`; everyone else, Dependabot included, goes through a pull request whose checks pass. A
pull request that changes only docs runs none of those checks (CI's path filter skips it), so
the owner merges it with the bypass. If a job above is renamed, update the ruleset to match.

### 7. Set the privacy and terms links

The site ships two pages, `/privacy.html` and `/terms.html`. They describe this project's own live site, so read and change them before you run your own. The app links to them, but the scripts do not set the links on Microsoft's sign-in page. To set those ([Microsoft docs](https://learn.microsoft.com/en-us/entra/external-id/customers/how-to-customize-branding-customers)):

1. Sign in to the [Microsoft Entra admin center](https://entra.microsoft.com) as at least an Organizational Branding Administrator, and switch to the external tenant.
2. Go to **Entra ID > Custom Branding** (or search for **Company branding**). On the **Default sign-in** tab, choose **Edit**.
3. On the **Layout** tab, make sure the footer is shown.
4. On the **Footer** tab, tick **Privacy & Cookies** and **Terms of Use**. For each, enter the display text and the URL: `<staticWebAppUrl>/privacy.html` and `<staticWebAppUrl>/terms.html`. Without your own text and URL, Microsoft's default links are shown.
5. Choose **Review + save**.

**Keep both pages true.** Check and update both, with a new effective date, whenever what the app stores or sends changes, and before you turn on monitoring (`-EnableMonitoring`): the privacy page says it is off.

### 8. Set up the uptime monitor

A free monitor outside Azure and GitHub asks for `/api/health` every 5 minutes. It does two jobs: it is the **main outage alert**, and it **keeps the free API awake**, because App Service F1 unloads an app after roughly 20 minutes without a request. This app has used one from UptimeRobot since 22 December 2026. The scripts do not create it. In UptimeRobot, or a similar service:

1. Create an account and confirm the address the alerts go to.
2. Add a monitor of type **Keyword**, not plain HTTP. When the API loses its database, `/api/health` still answers 200 and only its body changes, so a plain monitor would miss that outage.
3. URL: `<apiUrl>/api/health` (the `apiUrl` output). Method: **GET**.
4. Keyword: `"status":"ok"`, quotes included and no spaces. Alert when the keyword **does not exist**.
5. Interval: **5 minutes**. Choose who is alerted, and save.
6. Check that it shows the API as up after its first request.

The request needs no sign-in and sends nothing about any user. Keep the account's name, address and API keys out of this repository.

**What it costs:** nothing in money, and about 6 of F1's 60 CPU minutes a day. That was worked out from Azure's `CpuTime` metric on 22 December 2026 (about 1.3 seconds every 5 minutes with the app loaded and otherwise idle), not measured over a whole day.

**What it sees:** the API being down, a database that does not answer, and the whole app's [daily limit](ARCHITECTURE.md#daily-byte-budgets) for recipe lists being spent (`"status"` is then `"limited"` until midnight UTC, and recipes do not load for anyone). When the database stops answering while the API runs, `"status"` changes from `"ok"` to `"unavailable"`: with Cosmos DB, which the API asks every 5 minutes, within about 6.5 minutes; with PostgreSQL only after somebody was affected, see below. When the API starts and cannot reach it, that takes up to 77 seconds; until then `"status"` is `"ok"`, so a restart during an outage can look healthy for one check. Either way it changes back by itself once the database answers ([how](ARCHITECTURE.md#api)). The `X-Store-Check` header, which the deploy and `keep-warm.yml` read, tells `pending` from `ok`.

**With PostgreSQL an outage shows later, or not at all while nobody uses the app.** The API does not ask a healthy database by itself, because that would keep it awake and use up the free compute-hours. So:

- `"status"` stays `"ok"` until a user's request has failed because of the database. Then the API tries four times itself, and says `"unavailable"` within about 77 seconds, or about 17 if each try fails at once. *Worked out from the waiting times in the code, not measured.*
- When the database works again, `"status"` is `"ok"` within about 10 seconds of the first request that the database answers. If nobody uses the app, it changes at the API's own next try: 1 minute after the last one at first, later up to 30 minutes.

`keep-warm.yml` stays on as the backup alert, for when the monitor is paused, removed or itself down.

### The workflows

- `.github/workflows/ci.yml` lints, tests and builds the frontend, runs the browser end-to-end tests, and builds and tests the .NET API. Its `postgres` job (`API PostgreSQL tests`) runs the PostgreSQL stores, the whole API on them and the copy and restore tools' tests, on a real PostgreSQL 18 that `scripts/postgres-tests.sh` starts with a throwaway password; it is skipped when a change touches only the web app's files, its tests or docs. Its `cosmos` and `cosmos-blocking` jobs are skipped while the Cosmos DB tests are [set aside](#run-the-cosmos-db-tests). Switched on, `cosmos` runs those tests against the emulator, one batch per job, side by side, each with a fresh random key and no stored secret, and `cosmos-blocking` combines the blocking batches into one check for the ruleset (see [In CI](#in-ci)). It is also the deploy pipeline, so each push to `main` runs the checks once: its **Deploy API** job runs after the frontend, API, end-to-end and PostgreSQL checks, and the Cosmos DB ones when they are switched on, pass for that commit, and its **Deploy web** job after the frontend, API and end-to-end checks. When the API changed too, **Deploy web** runs only after **Deploy API** succeeds, and not at all if that deploy failed or was skipped. When only the web app changed, it waits for the PostgreSQL and Cosmos DB jobs to finish, or to be skipped, but deploys even if one failed, because the site does not use that code. Each runs only when the push changed that part; `scripts/deploy-targets.py` holds the rule (tested by `scripts/test_deploy_targets.py`, which CI runs first): `server/**` except tests, tools and Markdown deploys the API; `src/**`, `public/**`, `index.html`, `redirect.html`, `privacy.html`, `terms.html`, `package.json`, `package-lock.json`, `vite.config.ts`, `tsconfig.json` and `staticwebapp.config.json` deploy the web app; each deploy workflow's own file deploys its part; nothing else deploys. The changes are counted from the last successful CI push run on `main`. Right before deploying, each deploy workflow runs `scripts/deploy-guard.py` (tested by `scripts/test_deploy_guard.py`, which CI also runs first): it fails the deploy if a newer commit has already passed CI on `main`, which happens only when an older run is re-run. The API deploy also runs `scripts/runtime-guard.py` (tested by `scripts/test_runtime_guard.py`): see [Move the API to another .NET version](#move-the-api-to-another-net-version). Pull requests run the checks and never deploy. Runs on `main`, manual ones included, queue one at a time and are never cancelled mid-deploy. For a manual deploy or a redeploy, run **CI** on `main` with **deploy** set to `api`, `web` or `both` (see [After setup: deploy the app](#after-setup-deploy-the-app) for how re-runs and manual runs behave). CI skips pushes and pull requests that change only files it neither builds, tests nor deploys: Markdown, `docs/`, `LICENSE`, `.gitignore`, the Bicep templates and `infra/bicepconfig.json` (but not `infra/cosmos-indexing-policy.json`, which its tests read), the PowerShell scripts, `.env.example`, `swa-cli.config.json`, `dependabot.yml` and the workflows other than `ci.yml` itself, the two deploy workflows and `backup-alert.yml`.
- `.github/workflows/bicep-lint.yml` builds and lints the Bicep templates (and compiles `main.bicepparam` with placeholder values) on pushes and pull requests that change `infra/` (including `infra/bicepconfig.json`) or the workflow itself. `infra/bicepconfig.json` raises every linter rule that is on by default to an error, and the workflow also fails on any warning left (such as a compiler warning), so a template with a linter finding cannot pass. It also checks three Cosmos DB values in the compiled template and fails if one is not the pinned value: the container's default TTL (`-1`, so recipes never expire), its partition key (`/userId`) and the account's throughput cap (1,000 RU/s). To change one on purpose, change it in the workflow too. It signs in to nothing and deploys nothing.
- **Infrastructure drift** is not checked automatically: a scheduled `what-if` would need the deploy identity to read the whole resource group and run what-if there, and it has only Website Contributor on the API web app. Check by hand before an infrastructure change, and now and then: with the same `RV_*` environment variables as [Deploy the infrastructure](#3-deploy-the-infrastructure), run `az deployment group what-if --resource-group rg-recipevaultapp --parameters infra/main.bicepparam`. It changes nothing. Even when Azure matches the template it normally lists some noise, because [what-if cannot resolve `reference()` and can report defaults Azure set by itself as deleted](https://learn.microsoft.com/en-us/azure/azure-resource-manager/templates/deploy-what-if). Expect these (seen 21 December 2026), and investigate anything else:
  - **Cosmos DB account:** `analyticalStorageConfiguration`, `defaultIdentity` and `sqlEndpoint` listed as removed.
  - **Database and container:** the database's `options` (400 RU/s) listed as added; the container's `backupPolicy`, `conflictResolutionPath` and the `/"_etag"/?` excluded path listed as removed.
  - **Cosmos DB role assignment:** `principalId` changing to a `[reference(...)]` expression.
  - **API web app:** `ftpsState`, `localMySqlEnabled`, `minTlsVersion` and `netFrameworkVersion` listed as added.
  - **Static Web App:** `deploymentAuthPolicy`, `stableInboundIP` and `trafficSplitting` listed as removed, and `buildProperties` as added.
  - **Static Web App's GitHub link:** the live site shows one. Without `RV_STATIC_WEB_APP_NAME`, what-if lists it (`repositoryUrl`, `branch` and `provider`) as removed, because the template leaves `repositoryUrl` empty. Whether a redeploy really unlinks it is unverified. `provision-azure.ps1` sets the variable, so it leaves the site alone.
  - **App settings of the API:** do not count on what-if to warn about one that would be removed. It is reported to leave them out (*not checked for this guide*). `provision-azure.ps1`, also with `-WhatIf`, names those that it keeps although the template does not know them, and those that it removes.
  - `Ignore` entries: resources in the group that this deployment does not include, such as the External ID tenant.
- `.github/workflows/codeql.yml` and `.github/workflows/secret-scan.yml` scan the code and the history. CodeQL skips the same files as CI, except that it also skips the rest of `scripts/` (shell and Python) and all of `infra/`, and does scan the other workflows. The secret scan runs on every push to `main` and every pull request to it, docs included. It looks at the files as they are and at the whole history, and it fails if there is a `.gitleaksignore`, which would hide findings. If a test needs a made-up `postgresql://` address, write `{Password}` in it and put the made-up value in with `.Replace`, or the scan takes it for a real one. `.github/workflows/dependency-review.yml` checks new dependencies on pull requests that change `package.json`, `package-lock.json`, a `.csproj`, `server/global.json` or a workflow.
- `.github/workflows/actionlint.yml` checks every workflow file with actionlint on pushes to `main` and pull requests to it that change any file in `.github/workflows/`. Any finding fails it. It deploys nothing.
- `.github/workflows/setup-scripts.yml` tests the PowerShell setup scripts on pushes to `main` and pull requests to it that change a `scripts/*.ps1` file, `scripts/postgres-tests.sh`, `infra/main.bicep`, `infra/main.bicepparam`, the SQL files, the key tool (`server/tools/RecipeVault.Restore`), `server/Directory.Build.props`, `server/global.json` or the workflow itself. `scripts/test_provision_azure.ps1` runs them against stand-ins, and `scripts/test_postgres_sql.ps1` runs the SQL side on a PostgreSQL 18 of its own (*that job has not run on GitHub yet*). The workflow signs in to nothing, needs no secret and deploys nothing. It is not a required check.
- `.github/workflows/nuget-audit.yml` looks every Thursday, or when started by hand, for known security advisories in the NuGet packages of every .NET project, the tools and the PostgreSQL and Cosmos DB tests included. It covers indirect packages, which Dependabot does not, and fails with a list of each package, its version, severity, advisory and the projects that use it. `scripts/nuget-vulnerabilities.py` decides, because `dotnet list package --vulnerable` succeeds even when it finds something; CI's API job runs its tests (`scripts/test_nuget_vulnerabilities.py`). It signs in to nothing and deploys nothing.
- `.github/workflows/postgres-soak.yml`, started by hand, runs the tests of CI's `postgres` job 20 times at once. All 20 had to pass before the live app moved to PostgreSQL, and did. That was this project's own rule for that one move: an ordinary change needs only CI's own run. It needs no secret and deploys nothing.
- `.github/workflows/cosmos-soak.yml`, started by hand, runs the Cosmos DB tests 20 times at once to measure how reliable the emulator is. It deploys nothing. It is disabled on GitHub while those tests are [set aside](#run-the-cosmos-db-tests).
- `.github/workflows/deploy-web.yml` builds the SPA, uploads only `dist/` to the Static Web App (`skip_api_build: true`), then smoke-checks the live site: it must answer 200 with the app shell and the same hashed script as this build within about two to three minutes, or the job fails. It has no trigger of its own; CI calls it.
- `.github/workflows/deploy-api.yml` signs in to Azure with **OIDC (no stored Azure credential)**, publishes the API with this commit's SHA stamped into it (`-p:SourceRevisionId=<commit SHA>`), stops if the web app runs another .NET version than the build needs, deploys it to the web app, then checks `/api/health`. The job fails unless, within five minutes, the route answers 200 with an `X-Build` header equal to this commit (so an old build still answering does not count) and `X-Store-Check: ok` (the API has reached its database since it started). `pending` means its first attempts are still running, `failed` that none has got an answer yet; the API asks again after a minute (with PostgreSQL the waits then get longer), so a short database fault can still end in `ok` and a passing deploy. A build published without that property reports `X-Build: unknown`. It has no trigger of its own; CI calls it.
- `.github/workflows/keep-warm.yml` is scheduled to ping `/api/health` every 15 minutes. It is the backup outage alert; the main one, which also keeps the app awake, is the [uptime monitor](#8-set-up-the-uptime-monitor). It was re-enabled on 21 December 2026. It cannot be relied on to keep the app loaded: GitHub runs scheduled workflows on a best-effort basis, and its last two scheduled runs before it was disabled (19 December 2026) started three hours apart, far longer than F1's idle unload. The first scheduled run after it was re-enabled came 5 hours 46 minutes later. Check when it last ran with `gh run list --workflow keep-warm.yml`. Its CPU cost was measured on 21 December 2026 with Azure's per-minute `CpuTime` metric against the plan's quota of 3,600,000 ms a day (60 minutes): a health ping used about 19 ms, the app loaded but idle about 0.3 to 0.4 seconds a minute, and a cold start 20.8 seconds. Kept loaded all day, that would be roughly 7 to 10 minutes of the 60 (worked out from those one-off samples, not measured over a day). Turn it off with `gh workflow disable keep-warm.yml`. As an alert it can be hours late, for the same reason. A run fails when the API is not healthy (200 with `"status":"ok"`, and no `X-Store-Check: failed` header, which means it cannot reach its database, since it started or since a later outage) after four tries 30 seconds apart (about 90 seconds in all when answers are fast, up to about 5.5 minutes when every try reaches its 60-second limit), which a cold start gets through, and GitHub notifies whoever re-enabled it (or last changed its schedule) of the failed run. While the database does not answer, the API asks it again every minute, so the alert stops once it does. With PostgreSQL a run sees an outage only after a user met it, and the end of one up to 30 minutes late ([why](#8-set-up-the-uptime-monitor)). Per GitHub's docs, GitHub disables a scheduled workflow in a public repository after 60 days without repository activity; re-enable it the same way.
- `.github/workflows/backup-alert.yml` asks `/api/health` once a day, or when started by hand, how the app's own backups of PostgreSQL are doing (the `X-Backup` header). It fails when the last backup failed, when the newest is 28 days old or more (the app renews it at 27 days even if nobody uses it), when the header is not one it knows, or when the API gives no usable answer in four tries. It also fails when the newest backup holds less than half of an older one, because recipes may be lost then: on Mondays (UTC), always when started by hand, and every day once the newest full backup has fewer than 7 days left; otherwise that is a warning in its log. GitHub then notifies whoever last changed its schedule, about once a day until it is mended (for a smaller backup, once a week until those last days): [what to do](RESTORE.md#when-the-backup-alert-comes). A header that is missing or says `off` is fine while the app uses Cosmos DB. When the body says `"storage":"postgres"`, as it does now, it is a failure, so a forgotten `Backup__PublicKey` is noticed too. CI's API job tests it (`scripts/test_backup_alert.py`). It has no permissions, needs no secret and deploys nothing.

**Scheduled workflows switch themselves off.** In a public repository, GitHub disables scheduled workflows when no repository activity has occurred in 60 days ([Disabling and enabling a workflow](https://docs.github.com/en/actions/managing-workflow-runs-and-deployments/managing-workflow-runs/disabling-and-enabling-a-workflow)). Here that is `keep-warm.yml` (every 15 minutes), the daily `backup-alert.yml`, the weekly CodeQL scan in `codeql.yml` and the weekly `nuget-audit.yml`; after a quiet spell, check they are still on. To turn one back on: the repository's **Actions** tab > the workflow in the left sidebar > **Enable workflow**, or `gh workflow enable <file name>` (for example `gh workflow enable codeql.yml`).

## Run the Cosmos DB tests

**Set aside since 2027-01-01,** because of the move to PostgreSQL. CI builds these tests but does not run them, and Deploy API does not wait for them. Nothing of them is removed, so that they can come back.

### Switch the Cosmos DB checks back on

Do this when the app [goes back to Cosmos DB](#go-back-to-cosmos-db), or before if the return can wait:

1. **Run the tests in CI:** set the repository variable `RUN_COSMOS_TESTS` to `true` (GitHub > Settings > Secrets and variables > Actions > Variables), or run `gh variable set RUN_COSMOS_TESTS --body true`. Deploy API then waits for them again.
2. **Enable the soak workflow:** `gh workflow enable cosmos-soak.yml`.
3. **Require the check again:** add `API Cosmos DB tests (emulator, blocking)` to the required checks of the "Protect main" ruleset (Settings > Rules > Rulesets). Keep `API PostgreSQL tests` there too. Add it only with the variable set: without it the check is skipped, and GitHub counts that as passed.

### Run them on your computer

`server/tests/RecipeVault.CosmosTests` tests the Cosmos DB repository against the Azure Cosmos DB emulator. The project is not in `server/RecipeVault.slnx`, so the normal test run needs no emulator. Every test is in the `CosmosEmulator` category; without the emulator they **fail** with instructions, they never skip.

You make up your own throwaway key and start the emulator with it, so there is no key to look up or store. The key opens only that local emulator, never a real Azure Cosmos DB account.

**Never put the key in the repository:** this repo keeps every key out of its files, docs and commits. So don't write it to `.env`, `appsettings*.json`, `launchSettings.json` or a script. The commands below keep it in a variable that lasts only until you close the terminal, and the key never appears on screen.

1. Make a random key for this terminal session:
   ```powershell
   $env:COSMOS_EMULATOR_KEY = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(64))
   ```
2. Start the emulator in Docker with that key (the image CI uses, pinned by digest):
   ```powershell
   docker run --detach --name cosmos-emulator `
     --publish 8081:8081 --publish 10250-10255:10250-10255 `
     --env AZURE_COSMOS_EMULATOR_PARTITION_COUNT=1 `
     --env AZURE_COSMOS_EMULATOR_ENABLE_DATA_PERSISTENCE=false `
     --env "AZURE_COSMOS_EMULATOR_KEY=$env:COSMOS_EMULATOR_KEY" `
     mcr.microsoft.com/cosmosdb/linux/azure-cosmos-emulator@sha256:9a4f69121f20c1d6502db84625c71ebb441ab61b01880a7b2d3d8031c6dac429
   ```
   It can take a couple of minutes to accept requests; the tests wait up to about 3 minutes.
   - **Already have a `cosmos-emulator` container from before?** Remove it first with `docker rm -f cosmos-emulator`. It holds no data you need.
   - **In a new terminal later:** read the key back from the running container instead of making a new one:
     ```powershell
     $env:COSMOS_EMULATOR_KEY = docker exec cosmos-emulator printenv AZURE_COSMOS_EMULATOR_KEY
     ```
   - **Emulator not at https://localhost:8081?** Set `$env:COSMOS_EMULATOR_ENDPOINT = "https://<host>:8081"`.
3. Run them:
   ```powershell
   dotnet test server/tests/RecipeVault.CosmosTests --filter "Category=CosmosEmulator"
   ```

Everything else runs without the emulator:

```powershell
dotnet test server/RecipeVault.slnx
```

Each run creates its own database (`rv-tests-<guid>`) and deletes it at the end.

### In CI

This describes CI with the checks [switched back on](#switch-the-cosmos-db-checks-back-on). The `cosmos` job then does the same thing automatically:
1. It starts one job per batch, side by side, each on its own runner. Each generates its own fresh random key and masks it, so it never shows in the log.
2. Each job runs its batch with `scripts/cosmos-tests-in-batches.sh` (`COSMOS_TEST_BATCH` names it), against a freshly started emulator with that key. First, `scripts/test_cosmos_batches.py` checks that the jobs together run every test class exactly once.
3. Each job uploads its logs as an artifact (`cosmos-test-logs-1` to `-5`), whether it passed or failed: each test in order with its result and time, a `.trx`, and the emulator's own log. They are kept for 90 days.

The five **blocking** batches run every emulator test except two marked `EmulatorLargeBatch`, and gate Deploy API. One job, `API Cosmos DB tests (emulator, blocking)`, passes only if all five did; it is the check for the "Protect main" ruleset. The batches used to run one after another in a single job. Side by side they should finish in about the time of the slowest one, which is an estimate until a real run has been measured. **Large batch, non-blocking** runs just those two (the recipe cap holding through every save path, and a batch just under our size limit fitting under Cosmos's 2 MB); it reports its result and logs (`cosmos-test-logs-large-batch`) but cannot fail the run. The emulator cuts off their large batches on GitHub's runners now and then (7 failures in 6 of 20 soak runs, December 2026), so the owner chose not to let that block a deploy. The same rules are also checked, without the emulator, by tests that do block (`RecipeLimitTests`, `RecipeLimitEndpointTests`, `RecipeBatchLimitTests`).

Each key is thrown away when its job ends. No repository secret is needed. CI's Deploy API job runs only if the blocking batches pass. Its Deploy web job runs after Deploy API, so it also waits for these jobs to finish, but a failure here stops it only when the API changed too.

The same script runs locally (Docker needed) and keeps its logs in `cosmos-test-logs/<time>/`, which git ignores. Nothing deletes them; remove the folder yourself when you no longer need it.

`.github/workflows/cosmos-soak.yml` runs the same tests 20 times at once on GitHub, each run on its own runner, to measure how often the emulator fails. It is started by hand (Actions > Cosmos DB soak > Run workflow), once it is enabled again, and deploys nothing.

### Why the emulator tests are run this way

Microsoft's Linux Cosmos DB emulator, the local stand-in the tests run against, has its own failures that the real service does not:

- **It crashes under one long run.** Running every test against one emulator crashed it inside its own HTTP stack (not out of memory), and the tests after the crash failed. Running the tests in batches, each on a fresh emulator, keeps each run short enough that its tests finish. The emulator can still crash near the end of a batch (its log shows it even in some passing batches); the soak workflow measures how often that reaches a test. Every test still runs once, with every assertion.
- **It sometimes drops a connection mid-response** ("The response ended prematurely", `ResponseEnded`), in tests that passed on the runs before and after. It has also timed out a request with `RequestTimeout (408)`. In CI's blocking check, a batch whose every failed test failed with one of those two errors, thrown by the client, runs once more, on a fresh emulator. So does a batch in which the emulator crashed: when Docker reports the emulator container exited or dead after the batch, and every failed test lost its connection or was refused one (what a crash leaves behind), it also runs once more. A test that reads a 408 status and asserts on it is not retried: that is an assertion failure, and `Cosmos_itself_refuses_that_batch` failed that way once locally (December 2026). The retry decision is read from the batch's `.trx` file by `scripts/trx-only-connection-errors.py`, which CI tests first. Any other failure, or a retry that fails, still fails the check. Each retry is a warning in the run and a line in its summary, and both attempts' logs are kept, so how often it happens stays visible. The owner chose this (December 2026) on the senior reviewers' recommendation, over making the check non-blocking. The soak workflow does not retry: it measures the emulator as it is.
- **It sometimes drops an oversized upload instead of answering.** The test that sends Cosmos a batch over its 2 MB limit expects the store to refuse it. Usually the emulator answers 413; in 2 of 9 local runs (December 2026) it closed the connection instead. The test accepts either as the refusal, and still checks that nothing was saved.

The owner chose that change to the test (December 2026) for one reason: the goal is a reliable CI that catches real regressions in the app without false alarms from the local emulator's quirks. The owner's judgement: the live app is unaffected, and the dropped connection is a limitation of the emulator under oversized payloads (not tested against the live service), so fighting its socket behaviour wastes engineering time.

## Cost

Everything runs on free tiers:

| Service | Tier |
| --- | --- |
| API | App Service **F1** (Free) |
| Website | Static Web Apps **Free** |
| Database | The live app: Neon **Free** ([its limits](DATABASE.md#limits-for-neons-free-plan)). A new installation without `-Database Postgres`, and the old database until it is deleted: Cosmos DB **free tier** (1,000 RU/s and 25 GB) |
| Sign-in | Entra External ID, free for the first **50,000 monthly active users** |
| Monitoring | **Off** by default ($0). When on: Log Analytics capped at 0.15 GB/day, one availability test, two alert rules |

Things to know:

- **Cosmos DB free tier:** one free-tier account per subscription, per Microsoft's docs. The template caps the account at 1,000 RU/s in total (`totalThroughputLimit`), so provisioned throughput cannot be raised past the free allowance. The cap does not cover storage: past 25 GB, storage is billed. *Unverified on a brand-new account:* [Microsoft says](https://learn.microsoft.com/azure/cosmos-db/limit-total-account-throughput) a capped account needs an explicit throughput value when creating a container, without saying whether that includes a container sharing its database's throughput, as `Recipes` does. The cap was added to this app's account after its container existed, and the full template has not been redeployed there since. If a deployment fails on that, set `totalThroughputLimit` to `-1` (Microsoft's value for no limit) in `infra/main.bicep`, deploy, set it back to `1000` and deploy again; this workaround is untested too.
- **F1** has a daily CPU quota (60 minutes) and unloads the app when idle. The [uptime monitor](#8-set-up-the-uptime-monitor) keeps it awake for about 6 of those minutes a day. Without one, or after a restart, the first request waits for the app to start (the web app waits up to 90 seconds and says the service is waking up).
- **F1** also sends at most 165 MB a day, per Microsoft's docs, and then answers every request with a 403 until midnight UTC. The API refuses large answers before that ([the budgets](ARCHITECTURE.md#daily-byte-budgets)). Whether Azure enforces the limit on this Linux app was not tested.
- **Monitoring is off by default so the app stays at $0**, which also means no Azure alerts. The free uptime monitor is the main outage alert. `keep-warm.yml` is the backup and can be hours late: its first scheduled run after it was re-enabled came 5 hours 46 minutes later, against a 15-minute schedule (check with `gh run list --workflow keep-warm.yml`). Turning monitoring on (`-EnableMonitoring`, or `RV_ENABLE_MONITORING=true`) costs roughly **$3-4 a month**: the availability test runs about 96 times a day (~2,900 a month) and the two metric alert rules have a small monthly charge each. *Approximate, from memory - check current Azure pricing.* That is more than the $1.00 budget alert suggested below, so raise the alert or expect it to fire. Log Analytics is free only up to its monthly ingestion allowance; the workspace's daily cap of 0.15 GB is meant to keep a month within it, and ingestion stops for the day when the cap is hit. Leaving monitoring off later does not delete resources an earlier run deployed.
- **Cosmos DB continuous backup (7-day tier):** see Azure's Cosmos DB pricing page for how backup and restores are billed.
- Set two **$1.00 budget alerts** in Azure Cost Management, so you hear about any charge: one on the resource group, and one on the whole subscription, which also catches a charge outside the group. This app has both. For each, open the resource group or the subscription in the Azure portal, choose **Budgets > Add**, set a monthly amount of 1, then add an alert threshold and your email address. A budget only notifies; it does not stop spending ([Microsoft docs](https://learn.microsoft.com/en-us/azure/cost-management-billing/costs/tutorial-acm-create-budgets)).

## Tear down

The Cosmos DB account carries a `CanNotDelete` lock (`cosmos-cannot-delete`), so deleting the account, its database or its container - or the whole resource group - fails until the lock is removed. That is the point: it protects the recipes that are in there. A PostgreSQL database at Neon is not in the resource group and has no such lock: delete it in Neon's console as well. The app's own backups of it are on the web app's disk and go with the web app, except the copies on your PC.

> **This deletes the whole app, with every recipe in Azure and the app's own backups on its disk. It cannot be undone by you.** First
> [copy the newest backup to your PC](RESTORE.md#1-get-the-backup) and [check it](RESTORE.md#2-check-it), if you may want the recipes again.

To tear the app down on purpose, remove the lock first, then delete:

```powershell
$account = az cosmosdb list --resource-group rg-recipevaultapp --query "[0].name" --output tsv
az lock delete --name cosmos-cannot-delete --resource-group rg-recipevaultapp `
  --resource-type Microsoft.DocumentDB/databaseAccounts --resource $account
az group delete --name rg-recipevaultapp
```

**If only the API's web app was deleted,** provisioning again makes a new one of the same name, with a new managed identity. *Worked out from the template and the script, not tried:*

- **First,** `provision-azure.ps1` stops, because no API says any more which database to use. Run it with `-Database Postgres` for the live app. It asks for the line from Neon, and because
  the database holds documents, it asks you to type `keep`. Settings that were only on the old web app are gone with it, such as the report address, the blocked links and the public
  backup key, and so are the app's backups on its disk.
- **Then the deployment probably fails at the Cosmos DB role assignment** (`sqlRoleAssignments`), with a message that its principal cannot be changed or that it exists already. The
  exact words are not known. The assignment of the old web app is still there under the same name, and names an identity that is gone.
- **What to do:** take the lock off, because the role assignments inherit it, and delete only the old role assignment. **Do not run `az group delete`, and delete neither the account nor its
  database.** This takes the lock off and lists the assignments:

  ```powershell
  $rg = "rg-recipevaultapp"
  $account = az cosmosdb list --resource-group $rg --query "[0].name" --output tsv
  az lock delete --name cosmos-cannot-delete --resource-group $rg `
    --resource-type Microsoft.DocumentDB/databaseAccounts --resource $account
  az cosmosdb sql role assignment list --resource-group $rg --account-name $account `
    --query "[].{name:name, principal:principalId, role:roleDefinitionId, scope:scope}" --output json
  ```

  The old web app's `role` ends in `000000000002`, and its `scope` is the whole account. Your own account can be in the list too, if you gave it access: `az ad signed-in-user show --query id --output tsv`
  shows its ID, so leave that one. Then, with the `name` of the old one:

  ```powershell
  az cosmosdb sql role assignment delete --resource-group $rg --account-name $account --role-assignment-id "<name>"
  ```

- **Provision again at once,** which also sets the lock again. Until then the account can be deleted by mistake. So do that too if you stop halfway.

Setting `enableCosmosDeleteLock` to false does not remove a lock that already exists (deployments only add and update); remove it with `az lock delete` as above.
