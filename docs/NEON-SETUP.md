# Set up Neon and PostgreSQL

How to give RecipeVault a PostgreSQL database at [Neon](https://neon.com), step by step, starting from nothing. You do not have to
be able to program. Do the steps in order, one at a time. Each one says what you should see, and what to do if you do not.

**Before you start, two warnings:**

- **Does your app already hold recipes in another database?** Then do not do [part 5](#5-tell-the-app-about-the-database) from here: switching the app over
  does not take the recipes along. Follow [the safe order for a move](setup.md#move-to-postgresql-the-safe-order) from its first step. It says when
  to come back here.
- **Is this for a damaged or lost database?** Then follow
  [the restore guide](RESTORE.md#restore-the-postgresql-database-from-the-apps-own-backup) instead.

**How sure is this?** Neon's pages and Microsoft's page were read on 1 January 2027. Setting names and messages were checked in this
repository's code. *Not tried* marks what nobody has done yet in the way it is written here. Names of buttons come from the official
pages, not from clicking through them, and can change. [The list of what was not tried](#what-was-not-tried) is at the end.

## Contents

[The short way: a script](#the-short-way-a-script), or by hand:

1. [What you need](#1-what-you-need)
2. [Neon: account, project and database](#2-neon-account-project-and-database)
3. [The table and the app's own role](#3-the-table-and-the-apps-own-role)
4. [The key for the backups](#4-the-key-for-the-backups)
5. [Tell the app about the database](#5-tell-the-app-about-the-database)
6. [Check that it works](#6-check-that-it-works)
7. [Change the password, or act on a leak](#7-change-the-password-or-act-on-a-leak)
8. [PostgreSQL on your own computer](#8-postgresql-on-your-own-computer)
9. [Common errors](#9-common-errors)

## The short way: a script

*Tested with stand-ins for Azure and Neon, and the SQL side on a PostgreSQL 18 on a PC. Never tried at Neon or in Azure. The way by hand, from part 3 on, is the
fallback.*

1. Read [Keep the secrets secret](#keep-the-secrets-secret). Then do [part 1](#1-what-you-need) and [part 2](#2-neon-account-project-and-database). If there is no API yet, leave out the line about the
   running app in part 1, and do the [prerequisites of setup.md](setup.md#prerequisites) instead.
2. Your PowerShell has to run on .NET 11. Type `[Environment]::Version`: the first number has to be 11 or more. PowerShell 7.7.1 has it. Also sign in
   with `az login`.
3. In that window, in the repository's folder, run one of these:

   | Your case | Command |
   | --- | --- |
   | There is no API yet | `./scripts/setup-all.ps1 -TenantSubdomain <sub-domain> -Database Postgres`, or only `./scripts/provision-azure.ps1 -Database Postgres` if the sign-in is set up |
   | The API runs on Cosmos DB | `./scripts/setup-neon.ps1`. Do steps 1 and 2 of [the move](setup.md#move-to-postgresql-the-safe-order) first. The script prepares the empty database, and the API stays on Cosmos DB |
   | The API runs on PostgreSQL and needs a new password | Not here: [part 7](#7-change-the-password-or-act-on-a-leak) |

4. **When it asks for a passphrase,** choose one as in [part 4](#4-the-key-for-the-backups). It asks twice. The key goes into the folder `recipevault-backup` in your
   user folder. **Make the second copy that part 4 asks for.** A key that is there already is used, never replaced. If Azure has a public key already, the script does not ask.
5. **When it asks for the line:** in Neon, click **Connect**, choose the database `recipevault` and the role `neondb_owner`, switch **Connection pooling** off, choose
   **Show password**, and copy the line. Paste it into the window. It appears as stars. This is the one time that you need the owner's password, and the
   script does not keep it.
6. Clear the clipboard history as the script says.
7. **A new API:** [deploy the app](setup.md#after-setup-deploy-the-app), then do [part 6](#6-check-that-it-works). **An API on Cosmos DB:** go on with step 5 of the move.

The script makes the table and the app's role, gives it a random password that nobody sees, and puts the connection and the public key into Azure. It stops if
the line is the pooled one, belongs to the app's own role or is not from Neon. `setup-neon.ps1` also stops if the database holds documents; for a
new API, `provision-azure.ps1` asks you to type `keep` first.

## Keep the secrets secret

Read this first. It takes two minutes and prevents most leaks.

| What | Secret? | Where it may be |
| --- | --- | --- |
| The password of your Neon account | **Yes** | Your password manager |
| The password of `neondb_owner`, the database's owner | **Yes** | Nowhere. By hand you need not look at it. The script asks for it once and does not keep it. Neon can make a new one at any time |
| The password of `recipevault_app`, the app's role | **Yes** | Only in `Postgres__ConnectionString` in Azure |
| The whole connection string | **Yes**, because the password is in it | Only there |
| The private backup key (the `.pem` file) and its passphrase | **Yes** | See [part 4](#4-the-key-for-the-backups) |
| The public backup key | No | `Backup__PublicKey` in Azure |
| The server's address (`Host`) | Not a password, but do not publish it | Azure and Neon |

- **Never type a password into a command.** PowerShell keeps every command in a history file on your PC.
- **Never put one into** a file, an email, an issue, a commit, a screenshot or a chat, and that includes a chat with an AI assistant.
- **Not even into an unsaved Notepad window:** the Notepad of Windows 11 can keep unsaved text on the disk.
- **After copying a password, clear the clipboard.** Press the Windows key and V. If a list opens, choose **Clear all**. Then copy any
  ordinary word.
- **In the Azure portal,** do not press **Show values**, and do not open **Advanced edit**: both show every secret at once.

In this guide, everything between `<` and `>` is a placeholder. Replace it, and the two signs as well.

## 1. What you need

- A web browser, and an email address for the Neon account. Neon's free plan needs no credit card
  ([pricing](https://neon.com/pricing), 23 December 2026).
- A password manager.
- The app itself, already running in Azure ([setup.md](setup.md)), and your sign-in to the [Azure portal](https://portal.azure.com) as Owner or
  Contributor.
- **PowerShell 7.** Type `$PSVersionTable.PSVersion` in its window. It has to be 7.4 or newer. If it is older, or starts with 5,
  [install the current one](https://learn.microsoft.com/powershell/scripting/install/installing-powershell-on-windows) and open "PowerShell 7".
- The .NET 11 SDK and a current copy of this repository on your PC. [How to get and check both](RESTORE.md#what-you-need-on-your-pc).
- A USB stick, or another second place, for the backup key.

## 2. Neon: account, project and database

### Make the account

1. Open the [Neon Console](https://console.neon.tech) and sign up. Stay on the **Free** plan.
2. In the **Account settings**, turn on two-factor authentication or add a passkey. Both are in the free plan
   ([security overview](https://neon.com/docs/security/security-overview)). Whoever gets into this account can read and delete every recipe.

### Make the project

A project is the room in which the database lives. Two choices are final: **the region and the PostgreSQL version cannot be changed
later**, only by making a new project and moving the data ([regions](https://neon.com/docs/introduction/regions), 21 November 2026;
[versions](https://neon.com/docs/postgresql/postgres-version-policy), 22 December 2026).

1. Click **New Project**.
2. **Project name:** choose one that you will recognise, such as `<your-project-name>`. If you have several apps, give each its own project.
3. **Region:** AWS US East (Ohio), `aws-us-east-2`. The [privacy page](../privacy.html) names Ohio. With any other region, correct that
   page first.
4. **Postgres version**, under **Postgres database**: **18**. It was the default on 22 December 2026. The app's tests run on 18.
5. Leave **Object storage**, **Functions**, **AI gateway** and **Neon Auth** off, if you see them. The app uses none of them.
6. Click **Create project**.

**You should see** the project's page. If Neon shows a connection string with a password now, close that window. You do not need it.

### Make the database

1. In the menu on the left, choose **Postgres database > Databases**.
2. Click **Add database**. Name: `recipevault`. Owner: `neondb_owner`. Click **Create**
   ([databases](https://neon.com/docs/manage/databases), 11 December 2026).

**You should see** `recipevault` in the list. Neon makes a database `neondb` by itself. The app does not use it, and it does no harm.

### Fix the size of the compute

The compute is the small computer that runs the database. Neon counts its use in compute-hours: size times hours. Neon's own
pages write "CU-hours" for the same thing; CU is the unit of size. On the free plan it can
grow up to 2 CU, which uses the free compute-hours eight times as fast as the smallest size.

1. Choose **Postgres database > Computes**, and **Edit** on the compute.
2. Choose a **fixed** size, and **0.25 CU**, the smallest. If you can only set a smallest and a largest size, set both to 0.25.
3. Click **Save** ([computes](https://neon.com/docs/manage/endpoints), 15 December 2026).

**You should see** 0.25 CU beside the compute.

**Scale to zero** means that the database goes to sleep after 5 minutes without use. On the free plan it is always on and cannot be
changed ([scale to zero](https://neon.com/docs/introduction/scale-to-zero), 1 January 2027). That is what you want: a sleeping database
uses no compute-hours. It wakes up by itself at the next request.

### The limits of the free plan

From [Neon's page about its plans](https://neon.com/docs/introduction/plans), 23 December 2026, for each project:

| Limit | How much | What happens when it is reached |
| --- | --- | --- |
| Compute | 100 compute-hours a month. At 0.25 CU that is 400 hours awake, about 13 a day | The database stops until the next billing period, or until you pay for a plan. **The app shows no recipes until then** |
| Traffic out of Neon | 5 GB a month | The same |
| Storage | 1 GB | Saving fails. Reading and deleting still work |
| History | 6 hours, and at most 1 GB of changes | Older states are gone. That is why [the app makes its own backups](#4-the-key-for-the-backups) |

None of these limits deletes data, and nothing is billed on the free plan.

The app holds back by itself, so that one person cannot use up the month's traffic in a day. Its daily limits are in
[DATABASE.md](DATABASE.md#limits-for-neons-free-plan). **It does not count the compute-hours.** Only you can see those.

### Look at the usage once a week

Open the project in Neon's console. The **Usage** panel on the **Overview** page shows all four numbers since the start of the billing
period. They can be an hour old ([usage](https://neon.com/docs/introduction/monitor-usage), 19 December 2026).

| Number | Fine | Look closer |
| --- | --- | --- |
| Compute | Up to about 23 compute-hours for each week of the period that is over | More than that |
| Network transfer | Up to about 1.1 GB for each such week | More than that |
| Storage | Below 0.6 GB | 0.6 GB or more. The app's log warns at that point too |

**If the compute is too high,** the database does not get to sleep. Every query wakes it and keeps it awake for 5 more minutes. Close every SQL Editor
and every page that shows tables in Neon's console, in case they ask it something. *Not checked: whether they do so while they are only open.* Then
check that the size still says 0.25 CU.

## 3. The table and the app's own role

Two files in this repository do the work. Both are in `server\src\RecipeVault.Infrastructure\Postgres\Sql`:

- `schema.sql` makes the one table that holds everything.
- `app-role.sql` makes `recipevault_app`, the role with which the app signs in. It can read, add, change and delete rows of that table.
  It can change or delete no table ([more](DATABASE.md#one-table)). So a stolen app password does less harm than the owner's.

### Run the two files

1. In Neon's console choose **Postgres database > SQL Editor**. At its top choose the database **`recipevault`**, not `neondb`.
2. Check where you are. Run:

   ```sql
   SELECT current_database(), current_user, current_setting('server_version');
   ```

   **You should see** `recipevault`, `neondb_owner` and a version that starts with `18`. If the first is another name, choose the database
   again. If the second is another name, stop here and run nothing more: what you make now would belong to the wrong role. Get help from
   somebody who knows PostgreSQL. Show them the message, never a password.
3. Open `schema.sql` with Notepad, copy all of it, paste it into the editor and run it. **You should see** no error.
4. Do the same with `app-role.sql`. **You should see** three warnings, for `lo_creat`, `lo_create` and `lo_from_bytea`, or no message about
   them at all. They do no harm ([why](RESTORE.md#3-make-an-empty-database)). An *error* is something else: nothing was changed then. Read what it says,
   and run the file again after mending it.

### Give the role its password

The SQL Editor keeps a history of what was run. So the real password must not be typed there. Instead, you give the role a temporary
password, and then let Neon replace it with one that appears only once, in a small window.

*Not tried: that **Reset password** works for a role that was made with SQL. Neon's page says only that such a role needs to have a password
first ([roles](https://neon.com/docs/manage/roles), 30 December 2026). If it does not work, see the note below the steps.*

1. In PowerShell 7, make a temporary password. This command holds no secret; the password is only in its answer:

   ```powershell
   [Security.Cryptography.RandomNumberGenerator]::GetString('ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789', 40)
   ```

2. In the SQL Editor, run this with the temporary password in it:

   ```sql
   ALTER ROLE recipevault_app LOGIN PASSWORD '<temporary-password>';
   ```

   If Neon says that the password is too weak, make another one in step 1.
3. **Go on at once.** Until step 5 is done, the history holds a password that works. Choose **Postgres database > Roles**.
4. Open the menu of `recipevault_app`, choose **Reset password**, then **Reset**. Be sure that it is not `neondb_owner`.
5. **You should see** a small window with the new password. **Leave it open, in its own browser tab.** You need it in
   [part 5](#5-tell-the-app-about-the-database), and will copy it straight from there into Azure.
   If you close it too early, nothing is lost: reset the password once more.

**If there is no Reset password, or it fails:** run step 2 once more with another new password, and use that one. It then stays
in the editor's history, where anybody with your Neon account can read it. That is a small extra risk, because such a person could
set a new password anyway. Leave the PowerShell window open: you copy the password from there in
[part 5](#5-tell-the-app-about-the-database). Close it after that, and clear the clipboard.

### Check the role

Open a second browser tab with the SQL Editor, choose the database `recipevault`, and do two things:

1. Run `app-role.sql` once more. It keeps the password, and takes back every right on the table that the role should not have.
   If it says `recipevault_app is a member of ...`, the role has got more power than it should. Stop, do not use it, and get help in the same way.
2. Run:

   ```sql
   SELECT count(*) AS documents,
          has_table_privilege('recipevault_app', 'recipevault.documents', 'INSERT') AS app_may_write,
          has_schema_privilege('recipevault_app', 'recipevault', 'CREATE') AS app_may_make_tables,
          (SELECT rolcanlogin FROM pg_roles WHERE rolname = 'recipevault_app') AS app_may_sign_in
   FROM recipevault.documents;
   ```

   **You should see** `0`, `true`, `false`, `true` (or `0`, `t`, `f`, `t`).

Then close every SQL Editor tab. An open one might keep the database awake (*not checked*).

### Find the address

1. In another browser tab, so that the small window stays open, go to the project and click **Connect**. Choose the database `recipevault`.
2. Switch **Connection pooling** **off**. It is on at first ([connecting](https://neon.com/docs/connect/connect-from-any-app), 29 December 2026).
3. Do **not** show the password. You only need the address: the part after the `@` and before the next `/`.

**You should see** an address of this form: `<your-endpoint>.us-east-2.aws.neon.tech`. Some have one more short part before `us-east-2`; take it as it is. **There must be no `-pooler` in it.** The
address with `-pooler` goes through a shared waiting room between the app and the database. The app keeps a small set of connections itself, and was tested without that room.

Do not copy the whole line that Neon shows. The app does not accept the form that starts with `postgresql://`.

## 4. The key for the backups

Neon's free plan can go back only 6 hours. So the app makes backups of its own, at most one a day, and locks them before they are
written. It needs a pair of keys:

- The **public key** locks. The app has it. It is no secret.
- The **private key** opens. Only you have it: a file on your PC, which opens only with a **passphrase** that you choose.

> **Without the private key or without its passphrase, nobody can open a backup: not you, not Neon, not Microsoft.** There is no way
> around that, and no "forgot my passphrase". You would still have the live database, but nothing to go back to when it is damaged.

1. **Write down a passphrase** of at least 12 characters in your password manager, before you make the key.
2. **Make the key:** do points 1 and 2 of [Set it up, once](RESTORE.md#set-it-up-once). The tool asks for the passphrase twice and shows nothing of it.
   **You should see** `The private key is stored.` and one long line: the public key.
   If it says that a file cannot be read or written, there is most likely a key already. Never delete or replace that one: the old backups need it.
3. **Leave that window open,** or keep the long line in a text file beside the key. It is no secret. You need it in part 5.
4. **Make the second copy now.** Copy the folder with the key file to a USB stick, and keep it somewhere else than the PC. Put the passphrase
   in a second place too, but **not on the same stick**: together they open everything.

**You should have** the key file in two places, and the passphrase in two others. None of them is the repository, a cloud folder, the server or a chat.

If you lose the key or the passphrase while the app still works: make a new pair under **another file name**, and put the new public key into
Azure. New backups then open with the new key. The old ones stay locked for ever.

## 5. Tell the app about the database

> **Stop if the app already holds recipes that you want to keep.** Follow [the safe order for a move](setup.md#move-to-postgresql-the-safe-order). After this
> part, the app shows what is in the new database, and that is empty.

The app needs three settings. Each name has **two** underscores in the middle:

| Name | Value |
| --- | --- |
| `Backup__PublicKey` | The long line from part 4 |
| `Postgres__ConnectionString` | The line in step 4 below. **Secret** |
| `Database__Provider` | `Postgres` |

You enter them in the browser, so that the password is in no command, file or log:

1. In the [Azure portal](https://portal.azure.com) search for **App Services**, and choose the API's web app.
2. Choose **Settings > Environment variables**, and there **App settings**. Not the page **Connection strings** beside it: the app does not look there.
3. Click **Add**. Name: `Backup__PublicKey`. Value: the public key. Leave the box for a deployment slot empty. Click **Apply** in this dialog only.
4. Click **Add** again. Name: `Postgres__ConnectionString`. Copy this line into **Value**. It holds no password yet:

   ```text
   Host=<your-endpoint>.us-east-2.aws.neon.tech;Database=recipevault;Username=recipevault_app;Password=<your-password>;SSL Mode=VerifyFull;Channel Binding=Require
   ```

   Then, **in that field**:
   - Replace `<your-endpoint>.us-east-2.aws.neon.tech` with the address from part 3.
   - Go to the tab with Neon's small window (or to the PowerShell window, if **Reset password** did not work), copy the password, come back, and paste it in place of `<your-password>`.
   - Check that the line is still one line, with no space at its beginning or end, and no `<` or `>` left.

   If the password holds a `;`, a quotation mark, an `=` or a space, reset it in Neon once more. Those signs have a meaning in this line.
   Click **Apply** in the dialog.
5. Look for `Database__Provider` in the list. Setup has most likely made it, with the value `Cosmos`. Click it, or **Add** it, and make the value `Postgres`. Click **Apply** in the dialog.
6. Now click **Apply** on the page itself, and confirm. All three are saved together, and the app restarts
   ([Microsoft's page](https://learn.microsoft.com/azure/app-service/configure-common), 12 December 2026).
7. Close Neon's small window, and the PowerShell window if the password is in it, and [clear the clipboard](#keep-the-secrets-secret).

**What the last two parts of the line do.** `SSL Mode=VerifyFull` encrypts the connection and checks the server's certificate, so
that nobody can pretend to be Neon. `Channel Binding=Require` ties the sign-in to that one connection. You need no certificate file. On Azure the
app does not start if one of the two is missing or weaker.

**Who can read the setting in Azure:** anybody with the role Owner or Contributor there, and the identity with which GitHub deploys the app.

`scripts/provision-azure.ps1` reads these three settings from the live app and keeps them when you run it again later, and so it does with every setting that its template does not know. All settings are explained in
[setup.md](setup.md#choose-the-database).

## 6. Check that it works

### The health page

In PowerShell 7, with the address of your API. Nothing in this is secret:

```powershell
$answer = Invoke-WebRequest 'https://<your-api-address>/api/health'
$answer.Content
$answer.Headers['X-Store-Check']
$answer.Headers['X-Backup']
```

| You should see | Meaning | If not |
| --- | --- | --- |
| `"storage":"postgres"` | The app uses PostgreSQL | `cosmos`: `Database__Provider` was not saved. Do part 5, steps 5 and 6 |
| `"status":"ok"` | The app is well | `unavailable`: the database does not answer, see [part 9](#9-common-errors). `limited`: a daily limit is used up, until midnight UTC |
| `X-Store-Check`: `ok` | The database answered after the app started | `pending`: wait two minutes and ask again. `failed`: see part 9 |
| `X-Backup`: starts with `ok` | There is a backup | `pending`: nobody has used the app since it started, or the first backup is still being made. Open a recipe and ask again. `off`: `Backup__PublicKey` is missing. `failed`: the app's log says why |

No answer at all after five minutes: the app does not start. See part 9.

### The app itself

The health page can be fine while something else is wrong, so try it as a user:

1. Open the site, and sign in. **You should see** the sample recipes of a new account.
2. Make a recipe, close the browser, open the site again. The recipe has to be there.
3. Ask the health page again after a few minutes. `X-Backup` should now start with `ok`.

### The backup alert

On GitHub choose **Actions > Backup alert > Run workflow**. **You should see** a green tick, and in the run's log how old the newest backup is.
From then on it runs once a day, and GitHub sends a mail when something is wrong with the backups
([what each mail means](RESTORE.md#when-the-backup-alert-comes)).

### Open a backup once

Only you can find out whether your private key fits. On the next day, [copy a backup to your PC](RESTORE.md#1-get-the-backup) and
[check it](RESTORE.md#2-check-it). Do this again every few months.

## 7. Change the password, or act on a leak

### With the script

**Before you start:** the app has no database for a few minutes, so choose a quiet time, unless the password leaked. Have Neon's
**Connect** window within reach: if the script stops halfway, it needs the owner's line. The steps by hand below are the fallback.

`./scripts/setup-neon.ps1 -NewPassword` changes only the app's password. It needs what [the short way](#the-short-way-a-script) needs in step 2. It signs in with the connection that is in Azure, sets a
new random password, ends the app's other connections and stores the new connection. If that does not work, for example because the old password is no longer valid, it
asks for the owner's line. If the app's role has other rights than it should, it stops before it changes anything and says what to do. If it stops halfway, run it again with the owner's line ready. *Not tried: the whole of it at Neon, and whether the app's role may change its own password there. On a PostgreSQL 18 on a PC it may.*

**After a leak** you can use it for steps 1 to 3 [below](#if-the-apps-password-leaked-or-may-have): open connections are ended too. Then go on with step 4. If it fails, do not lose time: do the steps by hand.

### Change it in peace

You need not do this regularly. Do it when somebody who could read it should no longer be able to. Choose a quiet time: between steps 1 and 3
the app can fail for a few minutes.

1. In Neon: **Postgres database > Roles**, the menu of `recipevault_app`, **Reset password**, **Reset**. Leave the small window open.
   (If that was not possible in part 3, use the `ALTER ROLE` line from there.)
2. In Azure: **Settings > Environment variables > App settings**, click `Postgres__ConnectionString`. Replace the **whole** value, as in
   [part 5](#5-tell-the-app-about-the-database), step 4. So you need not look for the old password in it.
3. Click **Apply** in the dialog, **Apply** on the page, and confirm. The app restarts.
4. Do [the checks of the health page](#the-health-page), and open a recipe.
5. Close the small window, and clear the clipboard.

### If the app's password leaked, or may have

Somebody who has it can read, change and delete everybody's recipes, from anywhere. **Do not wait for proof. Do this now, in this order:**

1. **Reset the password** in Neon, as in step 1 above. From then on the old one opens no new connection. Leave the small window open.
2. **At once, throw out whoever is still connected.** A new password does not end connections that are open, and through an open one somebody can go on
   deleting, and even change the password again. In Neon: **Postgres database > Computes**, the menu of the compute, **Restart
   compute** ([computes](https://neon.com/docs/manage/computes), 15 December 2026).
3. **Only now put the new password into Azure,** as in steps 2 and 3 above. Until this is done the app shows no recipes. That is all right.
   If the app's log then says `28P01`, do all three once more: somebody may have changed the password in between.
4. Close the small window, and clear the clipboard. Check the health page, and that your recipes are still there. If any were changed or deleted, do not wait: [copy the newest good backup to
   your PC](RESTORE.md#1-get-the-backup) before you do anything else.
5. Find out how it leaked, and close that hole. **Deleting a message or a commit is not enough:** whatever was once in a commit, a chat or a log
   counts as known for ever. Only the new password helps.
6. Assume that the recipes and user IDs were read. What else to look at is in
   [ARCHITECTURE.md](ARCHITECTURE.md#when-the-database-password-leaks).

### If something bigger leaked

| What | What to do at once |
| --- | --- |
| The password of `neondb_owner` | In **Roles**, reset the password of `neondb_owner`. Then do everything above for the app's role too, because the owner can change that one. Look at the list of roles: any that you do not know was perhaps made by the intruder. Get help before you remove it: it may own something that the database needs |
| Your Neon account | Change its password, and turn on two-factor authentication. Look in the account and the organization for members and API keys that you do not know, and remove them. Then do the line above |
| The private backup key **and** its passphrase | Make a new pair under another file name, and put the new public key into Azure ([part 4](#4-the-key-for-the-backups)). Whoever also has an old backup can open it, and no step changes that |
| Your Azure account | It can read every setting. Secure the account first, then do everything in this part |

## 8. PostgreSQL on your own computer

**To work on the app you need no PostgreSQL.** On your own computer it can keep its recipes in a local file
([how](DATABASE.md#local-json-file-store)).

**To run the PostgreSQL tests** you need Docker Desktop, the .NET 11 SDK and Git Bash, which comes with Git for Windows.

1. Start Docker Desktop, and wait until it says that it is running. To check, type `docker ps` in Git Bash. A line with headings has to appear, and no error.
2. In Git Bash, in the repository's folder:

   ```bash
   bash scripts/postgres-tests.sh
   ```

The script starts a PostgreSQL 18 of its own, makes up a password for this one run, and runs the tests. The server can only be reached from
your computer, its data is only in memory, and the script removes it at the end. You enter nothing, and it does not know Neon.

**You should see** `0 of 1 runs had failures.` at the end, and the folder with the logs. The other test projects and the script's options are in
[TESTING.md](TESTING.md#postgresql-tests).

**Never use real data here.** Do not copy the live database to your computer, and never give a test the live connection string:
the tests make and delete data. The tests need only what they make up themselves.

## 9. Common errors

First look at the health page ([part 6](#the-health-page)). For the app's log, type `az webapp log tail` with the names of your resource group and web app.
This needs the [Azure CLI](https://learn.microsoft.com/cli/azure/install-azure-cli), and `az login` first:

```powershell
az webapp log tail --resource-group <your-resource-group> --name <your-web-app>
```

Stop it with Ctrl+C. The app's own messages never hold the connection string.

### The app does not start

| The log says | What to do |
| --- | --- |
| `Database:Provider is not one of Cosmos, Postgres and LocalFile.` | There is a typing mistake in the value of `Database__Provider` |
| `Database:Provider is not set, but Postgres:ConnectionString is` | Add `Database__Provider`. The app does not guess |
| `Database:Provider is Postgres, but Postgres:ConnectionString is not set.` | The name is wrong, or it was added under **Connection strings**. It belongs under **App settings**, with two underscores |
| `Postgres:ConnectionString cannot be read.` | Most likely Neon's line that starts with `postgresql://` was pasted. Use the form from part 5 |
| `Postgres:ConnectionString has to contain SSL Mode=VerifyFull and Channel Binding=Require` | One of the two is missing or misspelt. Never weaken them to make the app start |
| `Postgres:ConnectionString needs Host, Database and Username.` | One of the three is missing |

(The log writes `:` where the setting's name in Azure has `__`. Both mean the same.)

### The app starts, but has no database

The health page says `"status":"unavailable"` or `X-Store-Check: failed`. A code of five characters in the log tells you more:

| Code or sign | Meaning | What to do |
| --- | --- | --- |
| `28P01` | The password is wrong, or the address. Neon gives the same answer when it does not know the address ([errors](https://neon.com/docs/connect/connection-errors), 28 December 2026) | Compare `Host` first, letter by letter. Then set the password again ([part 7](#change-it-in-peace)) |
| `28000` | The role may not sign in | The `ALTER ROLE ... LOGIN` step of part 3 is missing |
| `3D000` | There is no database of that name | Look at `Database=` in the setting, and at the list in Neon |
| `42P01` or `3F000` | The table is not there | `schema.sql` was run in another database, most likely `neondb`. Run both files in `recipevault` |
| `42501` | The role may not do this | `app-role.sql` was not run, or was run in another database |
| `53000` | The month's compute-hours are used up | Look at **Usage** in Neon. Wait for the next billing period, or choose a paid plan |
| `53100`, or saving fails and reading works | The storage is full | Look at **Usage** in Neon |
| `53300` | Too many connections | Something else uses the database too. Close it, or restart the compute |

### Other signs

| What you see | What to do |
| --- | --- |
| The first page after a quiet time is slow | Normal. The app and the database were asleep |
| The app is there, but your recipes are gone | Do not save anything. Look at `"storage"` on the health page, and at `Database=` in the setting: the app is most likely looking at another database |
| Neon's console says that the compute is suspended | After 5 quiet minutes that is normal: it sleeps. If it does not wake up, look at **Usage** |
| The compute-hours rise although nobody uses the app | See [the weekly look](#look-at-the-usage-once-a-week) |
| The backup alert sends a mail | [What each mail means](RESTORE.md#when-the-backup-alert-comes) |
| You changed something in the SQL Editor, and the app does not show it | [Restart the API](RESTORE.md#after-every-change-you-make-outside-the-app) |

## What was not tried

- **These steps as a whole.** The live database was set up on 1 January 2027 with a script that did the same things in another way. Nobody has followed
  this guide from beginning to end yet.
- **The scripts at Neon and in Azure:** `setup-neon.ps1`, with and without `-NewPassword`, and `provision-azure.ps1 -Database Postgres`.
- **An installation without a Cosmos DB account.** The template was compiled for it, not deployed.
- **Provisioning the live app again with this version** of the script, which keeps the other app settings and leaves the Static Web App alone.
- **Clicking through Neon's console and the Azure portal.** The names of the buttons come from the official pages.
- **Reset password** in Neon for `recipevault_app`, which was made with SQL, and which signs a new password can hold.
- **Changing the password later**, and everything about a leak. Practise the first once, at a quiet time.
- **Reaching one of Neon's limits.** What happens then is what Neon's page says.
