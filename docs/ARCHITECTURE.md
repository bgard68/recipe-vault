# Architecture

[Back to the main README](../README.md)

RecipeVault is a single-page web app and an API on Azure, with its data in [PostgreSQL](DATABASE.md#postgresql) on Neon,
all on free tiers. Until 1 January 2027 the data was in Cosmos DB, and the app can go back to it. This page covers how the parts fit, why each was chosen, and how the app stays
correct when requests repeat, race, time out or are cancelled, and when an account is
compromised.

## The parts

```mermaid
flowchart LR
    U[Browser: React SPA] -- "sign-in pop-up (PKCE)" --> E[Entra External ID]
    E -- "tokens, kept in the tab's sessionStorage" --> U
    U -- "HTTPS + Bearer token" --> A[ASP.NET Core API<br/>App Service F1]
    A -- "password, TLS" --> C[(PostgreSQL on Neon<br/>one table)]
    S[Static Web Apps Free] -- "serves the SPA" --> U
    G[GitHub Actions] -- "OIDC, no stored Azure credential" --> A
    G -- "deploy token" --> S
```

| Part | What it is | Free tier |
| --- | --- | --- |
| Web app | React 19, TypeScript, Vite, MSAL 5 | Static Web Apps Free |
| Sign-in | Microsoft Entra External ID | Free up to 50,000 monthly active users |
| API | ASP.NET Core on .NET 11 | App Service F1 |
| Database | PostgreSQL 18 on Neon | Neon Free: 100 compute-hours and 5 GB of traffic a month, 1 GB of storage |
| CI/CD | GitHub Actions | Free for public repositories |

## Why this stack

The goal was a personal app that costs nothing to run and holds as few secrets as possible. Each
choice below is marked with where its reason is recorded.

- **Cosmos DB for NoSQL (used until 1 January 2027, and kept to go back to).** It has a permanent free tier (1,000 RU/s and 25 GB), and its keys can
  be switched off at the platform level (`disableLocalAuth`), so the API reaches it only with its
  managed identity and RBAC; there is no connection string to leak (README, `infra/main.bicep`).
  A recipe is naturally one JSON document - a title, lists of ingredients and steps, tags - so it
  is stored as one, through the Cosmos DB SDK with no ORM (README). Continuous backup and a
  delete lock protect the data (`infra/main.bicep`).
  - *Partition key `/userId`:* every read and write is for the signed-in user, so each user is
    one logical partition. Queries never cross partitions, one user's data is isolated by
    construction, and an import or restore can be one transactional batch, which only works
    inside a partition. (This reasoning follows from the design; it was not written down at the
    time.)
- **PostgreSQL on Neon (live since 1 January 2027).** The owner decided on the move on 2027-01-01, so that the tests run on the real database
  engine and not on an emulator with faults of its own. Neon's free plan needs no card and stops at its limits instead of
  billing. The price: a stored password, a company outside Azure, 6 hours of history instead of 7 days, and hard
  [monthly limits](DATABASE.md#limits-for-neons-free-plan). The Cosmos DB code stays, so that the app can go back.
- **ASP.NET Core on App Service F1.** The API began as Azure Functions. It moved to an ASP.NET
  Core app on F1 to match the owner's other APIs, in Clean Architecture like the owner's other
  repositories, and because only the Functions host needed a storage account (commits `9292473`,
  `99686c5`). F1 is free but has a daily CPU quota and unloads when idle, which shaped the rate
  limits, the trimmed deploy package and the 90-second wake-up wait.
- **Entra External ID.** Sign-up, sign-in, password and passcode handling, MFA and signing-key
  rotation are Microsoft's, so the app stores no password and asks for none (README). The
  sign-in card can make one for a new user to copy to Microsoft's page: only in the browser's memory,
  never stored, sent or logged (`src/components/PasswordMaker.tsx`). Free up to 50,000 monthly active
  users.
- **MSAL with tokens in `sessionStorage`.** The owner chose this over memory in December 2026, so that
  a reload stays signed in. The account and its access, ID and refresh tokens stay in the tab until
  sign-out or until the tab is closed (`src/api/entraClient.ts`). MSAL stores them there as plain text,
  so a script injected into the page could read them; the CSP, which allows only the app's own scripts,
  is what guards against that. `localStorage` is not used: every tab would share it, and it outlives
  the tab. A refresh token works for 24 hours after sign-in, however often it is renewed, and
  Microsoft offers no setting to shorten that
  ([Microsoft](https://learn.microsoft.com/entra/identity-platform/refresh-tokens)). A tab the browser
  restores, or a duplicate of a signed-in tab, may still be signed in, so people should sign out on a
  shared computer. Sign-in stays a pop-up rather than a redirect, so the page keeps what is open in it.
- **Static Web Apps Free.** It serves static files with HTTPS and holds only public sign-in
  identifiers, no client secret (README).
- **React, TypeScript and Vite.** No reason was recorded; the commits only upgrade them.

## Server layers

Clean Architecture, enforced by tests (`LayerDependencyTests`, `ApplicationPortArchitectureTests`):

| Project | Holds | Depends on |
| --- | --- | --- |
| `RecipeVault.Domain` | `Recipe`, its input, rules and limits; links; timestamps; the meal plan and shopping list with their rules | nothing |
| `RecipeVault.Application` | `RecipeService`, the per-user cap, idempotency, the meal plan and shopping list service, sharing, the store interfaces | Domain |
| `RecipeVault.Infrastructure` | Cosmos DB store, PostgreSQL store and its backups, local JSON file store, sample recipes, batch limit | Application |
| `RecipeVault.WebApi` | Endpoints, sign-in, rate limiting, CORS, error handling, telemetry | Application, Infrastructure |

The web project never touches the Cosmos DB SDK, and Infrastructure never touches ASP.NET Core.
The web project also never uses the Application's store interfaces (`IRecipeRepository`,
`IIdempotencyStore`, `ISampleRecipeSource`) directly, only its services: `RecipeService`,
`IdempotentRecipeService`, `RecipePageService` (the paged list),
`UserDocumentService` (the meal plan and the shopping list), `RecipeSharingService` and
`SharedRecipeReader` (sharing), `RecipePhotoService` (own pictures), and `RecipeRemovalService`, which is
the one way for an endpoint to take a recipe away: it runs `RecipeDeletionService`,
`SampleRestoreService` or `UserDataService` and then removes the pictures. So no endpoint can skip validation, the
per-user cap, the version checks or the Idempotency-Key protocol. A create and an import run through one flow in both
`RecipeService` and `IdempotentRecipeService` (`RecipeAddition`), so the two cannot drift apart.

**Choosing the store:** `Database:Provider` names it: `Cosmos` (through `DefaultAzureCredential`), `Postgres` or `LocalFile`. A
name that is none of these, or a store without its settings, stops the API at start-up; it never goes on with another one
(`DatabaseSelection.cs`). Without the setting it is Cosmos DB if `Cosmos:Endpoint` is set, and otherwise the local JSON file;
on App Service it is a stop if a PostgreSQL connection is set too. See [DATABASE.md](DATABASE.md) and
[setup.md](setup.md#choose-the-database).

Two tools in `server/tools` are never deployed: `RecipeVault.DataCopy` copies the data from one database to the other, and
`RecipeVault.Restore` opens the app's own backups.

**Changing a stored field or a limit:** older documents, open browser tabs and an API rollback all mix old
and new code and data. Follow [Changing stored data](DATABASE.md#changing-stored-data).

## Web app layout

| Folder | Holds |
| --- | --- |
| `src/api` | Sign-in (`authApi.ts` over `authEntra.ts` for signing in to Microsoft and out, `authEntraAccount.ts` for the session's account, `authEntraToken.ts` for the API's token and `entraClient.ts` for MSAL's client and settings, `authDemo.ts` for the demo, `authLocalPreview.ts`, `authBackendProbe.ts`, `authStoredSignIn.ts` for what the tab keeps, `authOtherTabs.ts` for signing out duplicated tabs, `authRenewal.ts` for the pop-up that renews a sign-in), the recipe API (`recipesApi.ts` over `recipesHttp.ts` and the browser-only `recipesLocal.ts`), list paging, retries, timeouts, idempotency keys, ETag tracking |
| `src/hooks` | State and actions: recipes, refreshing the list, saving, mutations, pasting a recipe, import and export, restore, delete-all, ticks while cooking, session |
| `src/components` | The UI |
| `src/utils`, `src/types`, `src/data` | Pure helpers, types, and the sample recipes |

`src/api`, `src/utils`, `src/types` and `src/data` contain no UI code, hooks never import
components, and components reach sign-in only through `useSession` (no `src/api/auth*` module,
no MSAL); `test/architecture.test.mjs` enforces all three. Without Entra settings the app runs
in **local preview mode**: against the local API if it is running, or entirely in the browser if
not.

**The demo.** With Entra settings, `/?demo` (or "Try the demo" on the sign-in screen, which loads
that address) opens the app without an account (`src/api/authDemo.ts`). Its recipes, meal plan and
shopping list are in that browser's `localStorage`, under keys of their own. It has no sharing. It holds no token and sends nothing of the visitor's to the API or
Microsoft, not even the health check that wakes the API; `useSession` fixes its storage to the browser. All it asks
the API for is the [public recipes](#public-recipes) and their photos, without credentials. Linked
photos still load from their own sites; the samples' photos and the fonts (`src/fonts.css`) are part of the app. A bar says where the recipes are and offers
sign-in. A reload stays in the demo; leaving it takes `demo` out of the address. In a tab
that is signed in, loading `/?demo` opens the account and not the demo. Signing out, an expired session
and "Try the demo" itself remove the stored sign-in, so it never stands in the way. Demo recipes never move
to an account by themselves: export them, sign in, then import the file. Two tabs that keep recipes
in the browser share that storage, so a change is written into the recipe as it is stored at that
moment, and only in the fields the user changed: another tab's changes to the other fields stay, and a
recipe deleted there stays deleted (`src/api/recipesLocal.ts`). A sample recipe that the app gains later is
added to such a list once, on the next visit, unless the user has deleted all the samples
(`src/api/newSamples.ts`). An account gets it only through **Add back missing samples**. The demo has more
recipes than a new account, in `src/data/demoRecipes.ts`: the API does not know them. The site's owner can add
more from the app, put their own in the place of these, or turn these off ([Public recipes](#public-recipes)).

**Privacy and terms.** `privacy.html` and `terms.html` are plain pages without scripts, built as
extra Vite inputs (`vite.config.ts`) and linked from the sign-in screen and the footer. When to
update them is in [setup](setup.md#7-set-the-privacy-and-terms-links).

The web app reads the recipe list a page at a time (`GET /api/recipes?limit=100`, then
`&continuation=<token>` until the response's `continuationToken` is null or absent, as from an
API without paging) and merges the pages and their ETags (`src/api/recipeListPages.ts`). A token
the API already sent fails the load rather than looping. The list is newest `updatedAt` first,
so a recipe edited or added on another device while the pages are read can move ahead of the
continuation and be missed until the next load. A load does not detect this (it would cost an extra
read on every load); the Refresh button checks for it, for recipes that were on the list.

**Deleting data from the app.** "Delete my data" (Account, then tick the recipes, the meal plan, the
shopping list or everything, and type `DELETE`) sends `DELETE /api/me/data?parts=...` with
`X-Confirm-Delete-All: delete-chosen-data`, each attempt allowed the 90-second wake-up budget; in
browser-only mode (the demo and the local preview) it removes the same parts from local storage. A
chosen meal plan or shopping list sends no saves while the delete runs, and a save already under way
is waited for (`deleteWithDocuments`). The rest of this paragraph applies when the recipes are chosen.
The server deletes one recipe at a time and can stop part-way (a 429 or a timeout), so a failed
delete reloads the list to show what is left, and the success message gives a count only when
one uninterrupted request did the whole run. The delete is not sent while the app is still
waiting on a create, edit, duplicate, import or sample restore: the dialog's button waits
("Waiting for saves to finish") until they settle, so their recipes are deleted too. It waits
rather than cancelling, because a cancelled request may already have reached the server. It also waits
for a write from an earlier session of the same user. An import is cancelled when its session ends, so
after the same user signs in again the delete waits 30 seconds, as long as one attempt may take, for
the chunk that may still be saved (`src/utils/writesInFlight.ts`). This narrows the race but cannot
close it: a write the app gave up on (a timeout, or a 409 "still saving") is no longer waited for, nor
is a cancelled import that the server takes longer over. Either can still land after the delete, and
its recipes then show up on the next load. A favorite or rating change is not waited for; if its recipe is gone, the
usual 404 handling removes it. The delete also waits for a list load that is still running, and
when it succeeds it cancels any load started meanwhile, so an older list cannot bring the deleted
recipes back on screen.

**While the list loads,** New Recipe, Import, Restore samples and Export are disabled: a load that
read the list before a new recipe was saved would take that recipe off the screen, and an export
would be incomplete. Export stays disabled after a failed load too, until one succeeds. After a
failed load, "Try again" waits for any save, duplicate, import or restore still running.

**The Refresh button** reads the list again and shows what other tabs and devices have added, changed
and deleted, while the list stays on screen (`src/hooks/useRefreshRecipes.ts`):

- **What this tab does meanwhile wins.** A recipe it is saving, rating or deleting, or has saved since the
  read began, stays as this tab has it, because the read may be older (`recipeChanges.ts`).
- **An open recipe window follows the list,** and closes with a message if its recipe was deleted. An open
  form keeps its text and the version it was opened on, so saving it still finds a conflict.
- **Not in the read does not always mean deleted.** If the read has at least 100 recipes, one page, it may
  have missed one, as above. So the app asks for up to ten missing recipes one by one and takes off only
  those that answer 404 (`missedRecipes.ts`). The others stay, and the next refresh goes on.
- **A failed refresh** changes nothing on screen, says why, and does not end the session.
- **For ten seconds after a complete refresh** another press reads nothing, because each read sends the whole
  list and counts towards the [daily byte budgets](#daily-byte-budgets).

**While cooking.** Ticked ingredients and steps, and the chosen servings, are in the page's memory only
(`src/utils/cookingMemory.ts`). They outlast closing the recipe window, and go when the session ends or the
page is reloaded. After an edit a tick stays with its row's text, and goes if that was changed or removed.
Ticks on a shared page go with the page. The recipe window and the shared page keep the screen on until 20
minutes after the last touch, key press or scroll (`src/utils/screenWakeLock.ts`). A browser that cannot do
this, or refuses, lets the screen go dark as usual, and the user is not told.

**Unsaved changes in the recipe form.** Closing the form asks first if something in it has changed,
text in the "Quick paste list" or paste-a-recipe box included. While that is so, the browser also asks
before a reload, Back or closing the tab (`src/hooks/useLeaveWarning.ts`). Save adds the lines left in
the "Quick paste list" box to the ingredients.

**Typing during a save.** The fields stay open while a save runs; only the photo cannot be changed. When the save
succeeds, the app compares the form with what was sent (`src/hooks/useUnsavedChanges.ts`). If nothing is newer, the form
closes. Otherwise it stays open and says above the buttons that the newest changes are not saved yet
(`RecipeFormNewerNote.tsx`); the next save changes the recipe just saved, a new one included. One gap is left: if a new
recipe is changed during a save whose answer never comes, saving again can make a second copy, and the message says so.

**Your own photo.** In the recipe form a picture can be picked, pasted or dropped
(`src/hooks/usePhotoInput.ts`). What the API does with it is under [Pictures of a recipe](#pictures-of-a-recipe).

- **Choosing.** The file is untrusted. Its first bytes, not its name, say whether it is a picture, so an SVG is
  refused, and so is a file over 20 MB. Pasting text in a text box still pastes the text.
- **Shrinking** (`src/utils/shrinkPhoto.ts`). The browser draws the picture on a canvas and makes a new JPEG of
  at most 960 pixels a side and 100,000 bytes: first with less quality, then with fewer pixels. Nothing else
  that was in the file, such as where it was taken, leaves the browser.
- **Saving.** The recipe is saved first, then the picture (`src/hooks/recipePhotoSave.ts`). If only the
  picture fails, the form stays open and says so, and saving again does not make a second recipe. Uploads go
  one at a time.
- **Keeping on the device** (`src/api/photoStore.ts`). An account's pictures are kept in the browser's Cache
  Storage, by user, recipe and `photo`, so that they are downloaded once. Without Cache Storage they are kept in
  memory. A copy is removed when its picture is replaced or removed or its recipe is deleted, for a
  change on another device at the next load of the list, and all copies at sign-out. After a closed tab they are
  removed when the app next starts signed out.
- **The demo** and the browser-only preview keep their pictures there too, in a cache of their own, and nowhere else.
  They stay after leaving the demo. When the browser refuses that storage or it is full, saving says so.

**Importing a backup.** The API saves at most 100 recipes from one import and refuses a body over
1 MiB, so the web app splits a backup into chunks that fit both limits (`src/utils/importPlan.ts`)
and sends them one after another (`src/hooks/useImportExport.ts`). Each chunk is all or nothing;
the file as a whole is not. A chunk refused with 413 is sent again as two halves, and a recipe too
large even alone is named in the final message. Any other failure that outlasts the retries stops
the import, and the message says how many recipes were imported. Sign-out aborts the import, but
chunks already saved stay saved.

Before anything is sent, the app compares the file with the list (`src/utils/importRepeats.ts`). If the
list already has some of the recipes, it asks whether to import only the new ones, all of them, or none.
Only a recipe that is the same in everything but its ids, owner and dates counts as already there. An
import that may have saved something before it stopped is not compared again: the same file goes on with
the same requests, for as long as the server knows their keys (`src/utils/unfinishedImports.ts`).

A backup file holds the user's own pictures too, as base64 beside the recipes (`src/utils/backupPhotos.ts`). An
export takes them from the device and downloads the rest, and then waits for "Save file". An import sends them
after the recipes, one at a time (`src/hooks/useImportPhotos.ts`): to an account as they are in the file, which the
API then checks and cleans, and in the demo shrunk again as if they had just been chosen. A picture that
fails costs no recipe: the message names its recipe, and "Try again" sends only what is missing. A recipe
that the list already had gets its picture from the file only if it has none. A file over 64 MB is refused.

Two limits remain:

- The idempotency keys are only in the page's memory. Importing the same, unchanged file again after
  a failure adds nothing twice. After a page reload, or once the file has been edited, only the question
  above guards against copies, and it does not recognise a recipe that was changed since, in the app or in
  the file. When the file needs a correction, the message says which recipes to take out first (see
  [RESTORE.md](RESTORE.md)).
- The [per-user limits](#concurrency-and-race-conditions), 1,000 recipes and 20 MB, still apply. The
  chunk that would pass one is refused, and the import stops there.

**Pasting a recipe.** The new-recipe form can be filled in from pasted text
(`src/hooks/usePasteRecipe.ts`, `src/utils/parsePastedRecipe.ts` and the `pasted*.ts` files beside
it). It reads plain text, schema.org recipe data (JSON-LD), or a page's source that holds such data.
The paste is untrusted:

- It is read in the browser. The page it came from is never fetched.
- It is never rendered as HTML: a scanner, not a DOM parser, removes tags and invisible characters,
  and the result is shown only as text.
- It is never logged. If the parser throws, only the kind of error is reported.
- A paste over 2 MB is refused, and the work on nested or very long input is capped.
- Each field is held to the API's limits (`pastedLimits.ts`; a test compares them with the API's
  code), and only https links are kept; of several, the first usable one. Notes on the form point the
  user at what to check, such as a list that was cut short or servings that were not found. They are
  not a record of everything left out. A recipe whose fields fit but which is over the API's 64 KB
  request limit gets a warning.
- A wrong value is worse than none: a time or yield it is not sure of is left out, and an ingredient
  whose amount cannot be read in full stays one line.

It only fills in the form, asking before it replaces anything the user typed. Nothing is saved until
the user checks it and presses Create Recipe.

## Meal plan and shopping list

Each user has at most one meal plan and one shopping list. Each is one document, read and replaced
whole, with a version (`UserDocumentService`, `KitchenEndpoints`, `src/api/kitchenHttp.ts`).

- **Reading** returns the document and its version in `ETag`. If it was never saved, that is an empty
  document and `ETag: "none"`.
- **Saving** needs `If-Match`: the version the change was made to, or `"none"` for a first save.
  Without it the answer is 428, and `*` or a list of versions is a 400, because either could
  overwrite a change nobody saw.
- **If the stored version is another one**, nothing is written and the answer is 412 with the current
  version (`"none"` if there is no document). Of two saves made to the same version, one succeeds.

**Applying changes again.** The web app keeps a change as a function of the document, not as a new
document. After a 412 it loads the current version and applies the change to that, so a change made in
another tab or on another device is kept. A 412 can also mean that the app's own save was stored and
only the answer was lost. So if the current document is exactly what the app sent, it counts as saved;
otherwise the change is applied again (`src/api/userDocumentStore.ts`). Changes are written so that
applying one twice does no harm: the id of a new entry is made when the user clicks, and new values
are absolute ("6 servings", not "one more"). A save starts again up to four times on a newer version;
then the app shows a problem and tries again later.

**When a change no longer fits.** If the newer version is full, what still fits is saved, and the message
says how many of the user's new entries or items were not added and names up to four of them
(`src/utils/documentLosses.ts`). A change that cannot be made on the newer version is dropped with a
message.

**An open edit form on the shopping list** stays, with what was typed in it, when a newer list arrives
(`src/utils/openEdits.ts`). It says so if its item was checked off, unchecked or deleted meanwhile. Saving
changes only the fields the user edited, keeps the check from the other device, and adds a deleted item again.

**A checked item stays in its place** on the shopping list, crossed out, unless it becomes one row with a line
above it, as a second checked "salt" does. A row can stand for several stored
lines, such as the eggs of two recipes, and checked amounts are never added up, so checking such a row
stores it as one line with the total (`checkRow` in `src/utils/shoppingList.ts`); else it would fall apart
into its lines. Dragging an item, or moving it with its arrows, changes the order of the stored lines
(`useShoppingListOrder.ts`), so the order is the same on every device.

**When a change is saved.** A change shows at once and is sent one second after the last one, one request
at a time for each document. Leaving the view, hiding the page or coming back online sends it at once.
After a failed save the app waits 5 seconds, then twice as long each time, up to a minute
(`src/utils/documentSaveTimer.ts`). After an answer that the same request cannot change, such as a 400
or a 413, it does not try again by itself; the next change or a "send at once" above does.

**When the sign-in cannot be renewed,** a request ends in a 401. A 401 on either document does not end the
session while one of them has an unsaved change (`src/hooks/useKitchen.ts`), because a renewal can fail
once and work the next time. The change stays on screen, and the app says that it is not saved. The save
is not tried again by a timer, because a renewal may need a pop-up, which a browser allows only after a
click. With nothing unsaved in either document, a 401 on one ends the session, but not while the recipe
form is open, because that would close the form with everything typed in it. The app then says once that
the session may have expired. The session ends when the form closes, unless saving the recipe has shown
that the sign-in works (`src/hooks/useExpiryWhileEditing.ts`). A 401 while the recipe list loads always
ends the session, and that drops unsaved changes; one on the quiet read described next does not.

**A planned recipe that is not on the list** may have been added in another tab or on another device since
the list was loaded. Before the plan says that it was deleted, the app reads the list once more, with
nothing on screen changing meanwhile, and adds what is new (`src/hooks/useMissingRecipes.ts`,
`refreshRecipes` in `useRecipes.ts`). Until that ends, the week cannot be added to the shopping list. If
the read fails, the plan says that the recipe could not be loaded, and opening the plan again tries again.

**When the page is closed.** Saves are sent with `keepalive`, which asks the browser to finish them after
the page is gone. Browsers allow 64 KiB of such requests at a time, so the two documents share a limit of
64,000 bytes (`src/api/kitchenHttp.ts`); a save that does not fit is sent the ordinary way. Closing the
page with something unsaved sends it at once. The app has the browser ask before leaving only if a change
could still be lost, for example because the save is too large for `keepalive`, waits behind another
request, or has failed before (`src/hooks/useUserDocument.ts`). Known limit: a save is counted as sent
before its token is there. If the page is closed while the token is being renewed, that change is lost and
the browser does not ask.

**Signing out with something unsaved** first tries to save it, for a short time. If that does not work,
the user is told and stays signed in; signing out again leaves without the change
(`src/hooks/useSignOutWhenSaved.ts`).

**Known limit.** If a save was stored but its answer was lost, and another device has saved since, the app
cannot tell that its own change is already in. It applies the change again, so a value it set replaces the
one the other device set later on the same row: an item they unticked is ticked again. Rows are not
doubled or lost by this, with one exception: in a full meal plan, if the unsaved changes add a recipe,
remove it and add another, applying them again can remove one more entry from over 8 weeks ago. The app says so.

**Amounts** (`src/utils/scaleIngredient.ts`, `cookingAmounts.ts`, `shoppingCombine.ts`). A wrong amount is worse than none, so
the web app scales and adds up only what it can read with certainty:

- **In the recipe window and on a shared page,** other servings scale the amount, both ends of a range
  ("2-3" becomes "4-6"), and a second measure in brackets if it is certainly the same amount. An amount that
  cannot be scaled safely stays as written, with "(not scaled)" after the row. If only another quantity in
  the row stayed, the note is "(other amounts not scaled)".
- **A scaled amount is shown there as a cook can measure it,** in a smaller unit if needed: 1/2 cup for 16
  servings is 2 1/2 tbsp for 5, not 0.156 cup. One that is more than 2% off says "about", and one too small
  to measure says "less than". This is only for showing: the shopping list keeps and adds up the exact
  amounts, and shows them rounded the same way (`shoppingText.ts`), except pounds, ounces, kilograms and liters, which a
  scale or a jug shows. An item typed on the list stays as typed.
- **The word goes with the number,** on both screens: "2 eggs", "1 fillet". Only words whose plural is
  certain are changed (`plurals.ts`).
- **On the shopping list,** an ingredient that cannot be multiplied safely keeps its text with the number of
  times in front: "2 x 1 cup plus 2 tbsp flour". Such a row is not added to another one.
- **Rows for the same thing are shown as one,** with their total, only if both amounts are single numbers
  and their units convert exactly (cups and spoons, pounds and ounces, grams and kilograms, milliliters and
  liters) or are the same. Ranges are not added up. Rows without any amount, such as "salt", are shown once.
  Ticked and unticked rows stay apart.
  What each click added is stored as lines of its own; the total is made on screen (`shoppingList.ts`).

An entry keeps a copy of the recipe's title, so the plan can still show it after the recipe is
deleted. Limits: 200 planned recipes, 300 shopping items and 256 KiB a request; the rest are in
[DATABASE.md](DATABASE.md#limits). Input over a limit is refused with a 400, never cut short. When the
plan is full, the web app makes room by removing the oldest entries from more than 8 weeks ago, and
says so.

## Sending as text

**Send** on the shopping list, a recipe and the meal plan's week gives plain text to the device's own share
menu (`navigator.share`, in `src/utils/deviceShare.ts`). The user picks the app and sends it there. The app
sends nothing itself, makes no link, and does not learn which app was picked. **Send link**, beside Copy link
in the Share recipe window, does the same with a link the user has just made. The text is made in
`src/utils/messageText.ts`: a recipe has the amounts its window shows, and leaves out the description, the chef's
notes and the rating. Where the browser has no share menu, Send is not shown. It is not called Share, because Share recipe
makes a link that anyone can open.

## Sharing a recipe by link

A signed-in user can make a link to one recipe: `https://<site>/#share=<token>`. Whoever has the link
can read the recipe without an account, as it is at that moment, later edits included.

- **What it shows** is a fixed list of fields (`SharedRecipe.cs`): title, description, category,
  difficulty, times, servings, tags, ingredients, steps, and the photo and source addresses. The notes,
  rating, favorite mark, dates, ids and owner are not in the answer.
- **The token** is 32 random bytes from a cryptographic generator, 43 characters long. The browser does
  not send the part of an address after `#` to a server, and the shared page sends the token to the API
  in a request body, so it is in no request address and no request log line of the API. Anyone the link
  is passed on to can use it, and it stays in the browser's history.
- **Only a SHA-256 hash of the token is stored.** Someone who reads the database, a backup or a log
  cannot make a working link from it. The price is that the app cannot show a link a second time; the
  owner can make a new one, which ends the old one. A plain hash is enough, because 256 random bits
  cannot be guessed.

**Making a link** (`RecipeSharingService`) writes two small documents
([fields](DATABASE.md#share-record)): a *share record* in the owner's partition, which says which link
works, and a *lookup* in a partition named after the token's hash, which leads from the link to the
owner. The lookup is first written as pending, with an expiry of one hour. Any earlier link's lookup is
deleted, so that link stops here, and the share record is written with the new hash. If the recipe is
still there, the expiry is then removed, and only after that is the token returned.

**Why the lookup starts as pending:** a lookup can be found only by its hash, and the hash is kept only
in the share record. If the API stopped between the two writes, a permanent lookup could be left that
nothing can find to delete. A pending one deletes itself.

**Opening a link** (`SharedRecipeReader`): the API hashes the token, reads the lookup in the partition
named after the hash, then the owner's share record, which must hold the same hash, then the recipe,
which must have the creation time in that record. It then reads the share record once more, so a link
turned off meanwhile shows nothing. That is four point reads for a working link, one for an unknown
token and none for a malformed one. A malformed, unknown, replaced or turned-off token, a deleted
recipe and sharing being off all give the same 404. So does a link whose hash is in
`Sharing:BlockedLinks`, which the endpoint checks before it reads anything.

**How a link ends:** the owner turns sharing off for the recipe or for all recipes at once (**Account >
Stop All Sharing…**), makes a new link, deletes the recipe, deletes all their recipes, or, for a shared
sample, resets the samples to the originals. Whoever runs the site can also
[block one link](setup.md#take-down-a-reported-link); nothing stored changes, the recipe still shows as
shared to its owner, and the owner can make a new link.

**Sharing is off by default.** It is on only while `Sharing:ReportEmail` holds a valid address,
`Sharing:Enabled` is `true`, its default, and `Sharing:BlockedLinks` is empty or a valid list. A mistake
in any of them turns sharing off with a warning in the log, and does not stop the API. While it is off, no link opens and no new one can be made, but a link
can still be turned off. The stored records stay, so the links work again once sharing is back on
([setup](setup.md#shared-links-settings-and-takedown)). The address is a setting, not in the repository.
`POST /api/shared` returns it with the recipe, and the shared page checks it and makes a "Report this
recipe" email link of it. The message it opens contains the shared link, so whoever handles the report
knows which one it is.

**The same address is the private contact for signed-in users,** also while sharing is paused. The account
window asks `GET /api/auth/me` for it only when the user chooses "Show Contact Email", checks it, and offers
an email to ask for the account to be deleted or about privacy (`AccountContact.tsx`). The email has a line
for the sign-in address, which the user fills in: the app puts nothing about them in it. Whoever runs the
site then [deletes the account by hand](setup.md#delete-a-users-sign-in-account).

**Partial failures.** The lookup and the share record are in different partitions and cannot change in
one step, so `RecipeSharingService` keeps one rule: a lookup that does not expire is always named by its
owner's record.

| Action | Order | If it stops part-way |
| --- | --- | --- |
| Make a link | Add the new lookup with a one-hour expiry; delete the old lookup; write the share record; remove the expiry | The old link may already have stopped. The new token was not returned, so nobody has that link, and its lookup expires. The recipe may show as shared without a working link; making a link again or turning sharing off puts that right |
| Turn sharing off | Delete the lookup; delete the share record | The link stopped at the first step. The recipe still shows as shared, and turning it off again finishes the job |
| Turn all sharing off | The same for each shared recipe, one after another; then look for links made meanwhile | The links not reached yet still work. The app says that some may still work, and repeating it finishes the job |
| Delete a recipe | Delete the recipe; then turn its sharing off | The link stopped with the recipe. Records can be left; the same delete again removes them, and so does deleting all recipes. If the store is too busy for the second step, the answer is a 503 and not a 429, which the web app takes to mean that nothing was deleted |
| Reset the samples | Overwrite the samples; then remove the sharing of the versions that were overwritten | The links stopped with the reset. Records can be left; another reset removes them. A link made for a sample after the reset is kept |
| Delete all recipes | Turn all sharing off; delete the recipes; turn off any sharing added meanwhile | Repeat it, as for any delete that stopped |

Share records are written and deleted only at the version that was read. A request that loses to another
one tries again, up to five times in all, and then gives up: a 409 when making a link, a 503 when turning
it off, rather than say "off" when it may not be. Making a link also answers 409 if another request
replaced or ended it before it was finished. The user can simply try again.

**The shared page** (`SharedRecipePage.tsx`) loads without MSAL, so it starts no sign-in, and stores
nothing in the browser. It asks search engines not to list it. It loads the photo only after a click on
"Show photo", next to the name of the site the photo comes from, because that site then sees the
visit. A share link pasted into a tab where the app is running is offered in a new tab: opening it in
place would lose an unsaved form.

## Public recipes

One account, the site owner's, can put its own recipes in the demo and give them to new accounts, from the
recipe's window, its form and the "Manage demo" page. Nobody else sees any of that. The account is the one
whose user ID is in `Publishing:OwnerUserId` ([setup](setup.md#public-recipes)). Empty, the default, means that
nobody may publish, the public list is empty and new accounts get only the built-in samples; what was published
stays stored for when it is set again.

- **What is public** is a copy with a fixed list of fields, made when the owner publishes: title, description,
  category, difficulty, times, servings, tags, ingredients, steps and source address, and the notes and the
  owner's photo only if ticked. The user ID, the recipe's own ID, rating, favorite mark, photo link and dates
  are left out. A later edit is not public until the owner updates it.
- **Manage demo** is one list of the owner's recipes and those that come with the app, each with one switch: in the
  demo or not. The switch moves only when the change is confirmed. An own recipe that stands for one of the app's is one
  row with it (`src/utils/demoRows.ts`). **More** gives the recipe to new accounts, opens its notes and photo, or copies
  the app's recipe into the owner's own, unless the owner has one of that name. A notice at the top says how many
  recipes were edited, and its **Update all** sends those that need no question.
- **Notes and photo** of the owner's own go out only after a question that shows them, each with a box to tick. It is
  asked when they could go out for the first time or have changed since (`questionFor` in `demoRows.ts`, the one rule
  for the page, the recipe's window and the form).
- **Save and Update Demo** is in the form of a recipe that is in the demo. It saves first and then updates, or asks
  about new notes or a new photo. Enter in a field only saves. If the form stays open for something typed during the
  save, the update waits until that is saved with the same button. If the update fails, the recipe stays saved, and a bar
  says so and offers to try again.
- **Two devices.** The API stores all places of a recipe as they are sent. So an action that publishes, updates or moves
  one reads the list again first (`latestAction.ts`, `useDemoUpdate.ts`). Nothing is sent when what the owner ticked was
  said of other places than the recipe is in now.
- **Linking in the background.** The app links the samples of the owner's account, and each new copy, by itself
  (`useCopyLinks.ts`). An action pressed meanwhile waits for that, for 10 seconds at most; then nothing is sent, and the
  owner is told.
- **The public ID** is `seed-pub-` and 16 random hex characters. Making a recipe public again after removing it
  gives a new one.
- **Reading them** needs no sign-in, with rate limits and [daily byte budgets](#daily-byte-budgets) of their own.
  The list is served from memory, dropped after each change and read again after 10 minutes. A photo is read from
  the store on its first request, not with the list, because 20 photos every 10 minutes would use up the free
  throughput. After a failed read of the list the store is left alone for about 10 seconds. Only what the account
  in the setting published is served.
- **The demo** shows its built-in recipes at once and adds the public ones when they arrive. A copy the visitor
  has not changed follows updates and removal; a changed one stays, and a deleted one stays deleted. If the API
  does not answer, the demo goes on without them.
- **In the place of the app's.** One of the owner's recipes can stand for one that comes with the app, by a
  stored [link](DATABASE.md#links-to-the-apps-recipes) between the two. While the owner's is public in the demo, the
  list says which one it `replaces`, and the demo shows it instead. That is worked out each time the list is read
  from the store, so the app's recipe comes back by itself when the owner's is removed or deleted, or when the setting is
  emptied. A link is one to one, except that one to a deleted recipe may be replaced. An own recipe that only has the
  name of one of the app's is not linked unasked: the page offers **Use mine** or **Keep both**, and neither sends the
  recipe out.
- **Off.** The owner can turn off a recipe that comes with the app, also without one of their own in its place.
  Neither version is in the demo then, and the list names the app's under `hidden`. Off is one write to the links, and it
  outlives the deletion of the owner's recipe. After it the owner's version is taken out of the demo as stored
  too; if that step fails the answer is a 503, and the same request again finishes it. Publishing the owner's
  version in the demo turns it on again, after the new version is saved, so the app's does not show in between.
- **In a visitor's list** a replaced or hidden recipe goes, unless the visitor changed it or has it open. Its
  rating and favorite mark go over to the one in its place, and come back with it. One that the visitor deleted stays
  deleted, and so does the one that would take its place. "Add back missing samples" and "Reset" leave out what is
  replaced or hidden (`src/api/replacedSamples.ts`). Until the public list has arrived, a first visit shows the app's.
- **The app's own photo.** A recipe that stands for one of the app's can go out with the app's photo (`appPhoto`)
  instead of the owner's. That is a file of the web app, so the API neither stores nor sends it for this. The API accepts
  it only while the recipe still has that photo: it is the sample itself and has no picture of its own, or its
  picture is the one that was uploaded for the copy.
- **A new account** gets those marked for new accounts with the samples, as recipes of its own: later updates
  and removal do not change them. An existing account gets them only through "Restore sample recipes". Their
  photo is shown only while it is public. One that stands for a sample is given instead of it, under the
  sample's ID, so the account has one recipe and not two, also while the owner has it turned off in the demo. Such a
  recipe shows the app's photo while it has the sample's title, and otherwise none: the owner's own photo does not
  go with it. The owner's own account gets the app's samples.
- **Deleting the recipe,** or all recipes, in the owner's account ends its publication too, also while the setting
  is empty. Removing the recipe's photo removes the public copy of it; replacing the photo does not, until the
  owner updates. Deleting all recipes with "Delete my data" also removes the links, and with them every Off.
- **After a recipe is taken out,** a browser that has already loaded the photo can show it for up to 24 hours, and copies in
  accounts stay.

## API

| Method | Route | Does |
| --- | --- | --- |
| GET, HEAD | `/api/health` | Health check (anonymous); its `status` and the `X-Store-Check` and `X-Build` headers are described below |
| GET | `/api/auth/status` | Whether sign-in is configured (anonymous) |
| GET | `/api/auth/me` | The signed-in user, and `contactEmail`: the address in `Sharing:ReportEmail`, also while sharing is paused, or left out when it is empty or not valid. The account window asks for it when the user chooses "Show Contact Email" |
| GET | `/api/recipes` | List, with `q`, `category` and `favorite` filters, and each recipe's ETag; paged with `limit` and `continuation` (below). `q` reads `#tag` as the app's search box does: `#tag` and `#"two words"` keep recipes with that exact tag (all of them, if several). Unlike the app, which looks for each word, the rest is one phrase matched in the title, description, tags and ingredients, with its accents, and never a close match (`RecipeSearch`). `q` over 200 characters, or `category` over 100, is a 400 (`RecipeListEndpoint`) |
| GET | `/api/recipes/{id}` | One recipe, with its ETag |
| POST | `/api/recipes` | Create; accepts `Idempotency-Key` |
| PUT | `/api/recipes/{id}` | Update; accepts `If-Match` |
| DELETE | `/api/recipes/{id}` | Delete, and keep it for 30 days ([Deleted recipes](#deleted-recipes)); accepts `If-Match`. With `?undo=true` only if it can be kept, and the answer has its `deletedId` |
| GET, DELETE | `/api/deleted-recipes` | The user's deleted recipes that are still kept, newest first, without their content, and whether the list is `full`; DELETE removes them all for good, 204. It needs the header `X-Confirm-Delete-All: delete-chosen-data`, as deleting chosen data does, or it is a 400 and nothing is deleted: a request to remove one whose ID is empty or a dot arrives here |
| POST | `/api/deleted-recipes/{id}/restore` | Put one back; returns `recipe` and `newId`, with its ETag. 404 when it is not kept (any more), 422 with a `code` when a limit is reached |
| DELETE | `/api/deleted-recipes/{id}` | Remove one for good; 204, also when it was not there |
| POST | `/api/recipes/import` | Import up to 100 recipes at once, all or nothing; accepts `Idempotency-Key` |
| POST | `/api/recipes/samples/restore` | Restore missing samples, or reset them |
| GET, PUT, DELETE | `/api/recipes/{id}/photo` | The user's [own picture](#pictures-of-a-recipe) of the recipe. GET answers with the JPEG; PUT takes one as the raw body (`image/jpeg`); PUT and DELETE answer with the recipe and its new ETag |
| GET, PUT | `/api/meal-plan`, `/api/shopping-list` | The user's [meal plan or shopping list](#meal-plan-and-shopping-list); PUT needs `If-Match` |
| GET | `/api/recipes/{id}/share` | Whether the recipe is [shared](#sharing-a-recipe-by-link); the link itself cannot be read back |
| POST | `/api/recipes/{id}/share` | Make a new link, which replaces an earlier one; returns its token. 403 while sharing is off, 409 if another request changed the sharing at the same time |
| DELETE | `/api/recipes/{id}/share` | Turn sharing off; 204, also when it was off |
| DELETE | `/api/shares` | Turn off all of the user's links; 204 once none works, also when there were none. It works while sharing is off, is not atomic, is safe to repeat and shares the import rate limit |
| POST | `/api/shared` | Open a shared link (anonymous): `{ "token": "..." }` in the body; returns `recipe` and `reportEmail`, or 404 if the link does not work |
| DELETE | `/api/me/data` | Delete the user's recipes, meal plan, shopping list or several of these, chosen with `parts` (below); needs the header `X-Confirm-Delete-All` |
| GET | `/api/publications` | The owner's [public recipes](#public-recipes), the limits (`limit` 50, `newAccountsLimit` 20, `photosLimit` 20) and, as `builtIns`, the links to the app's recipes. Each public recipe says whether publishing it again would change what is public (`changed`), and whether that is so for the notes or the photo (`notesChanged`, `photoChanged`). Owner only: 403 for others |
| PUT | `/api/publications/built-ins` | Change links to the app's recipes: `{ "changes": [...] }` with 1 to 100 of them, all or none. Each has a `builtInId` and, if wanted, `recipeId` (null unlinks), `hidden`, `copiedPhoto` and `keepBoth`, which adds; what is left out stays. Returns all links. 404 when a recipe named is not the owner's, 409 when a link would not be one to one. Safe to repeat. Owner only |
| PUT, DELETE | `/api/recipes/{id}/publication` | Make the recipe public or update it, or remove it; DELETE is 204 also when it was not public. PUT is a 409 when the recipe's notes or photo are no longer what the owner was shown, and a 422 past a [limit](DATABASE.md#limits), with a `code` (`recipes`, `newAccounts`, `total` or `photos`) except when the recipe itself is too long. `appPhoto` may be left out. Owner only |
| PUT | `/api/recipes/{id}/publication/places` | Change only where a public recipe is shown: `inDemo` and `forNewAccounts`, both needed and at least one true. What is public of it stays as it is, and one that is off stays off. 404 when it is not public, 422 as above. Owner only |
| GET | `/api/public/recipes` | The public recipes (anonymous), with an ETag. A recipe has `replaces`, `appPhoto` and `appPhotoOf` (whose photo that is, for one only new accounts get), and the list `hidden`, only when there is something to say |
| GET | `/api/public/photos/{hash}` | The photo of a public recipe (anonymous), or 404 if it is not public now |

Every route except the health check, the sign-in status, `/api/shared` and `/api/public` requires sign-in, by a fallback policy, so a new endpoint is
protected unless it opts out. Errors are `{ "error": "..." }`. Every `/api` response is
`Cache-Control: no-store`, but for a 200 or 304 from the two public ones: `no-cache` for the list, a day for a photo. JSON responses are compressed with Brotli or gzip when the caller's
`Accept-Encoding` allows, at the fastest level to spare F1's CPU quota (`CompressionSetup.cs`).

**Health.** `/api/health` answers 200 whenever the API is up, so read the body, not only the code: its
`status` is `"unavailable"` while `X-Store-Check` is `failed`, whether the store stopped answering or was
never reached since the API started, `"limited"` while the whole app's
[daily limit](#daily-byte-budgets) for lists and shared links is spent, and otherwise `"ok"`. So a restart in the middle of an outage does not
look like a recovery, except while its first attempts run: the header is then `pending` and the status
`"ok"`, for up to 77 seconds. Two headers say more:

- `X-Store-Check`: whether the API reaches its store. After a start, a check in the background makes up
  to four quick attempts (17 seconds if each fails at once, 77 at worst), and the header is `pending`
  until one gets an answer (`ok`) or all have failed (`failed`). After `failed` it asks again every 60
  seconds until the store answers, then reports `ok` (`StartupStoreCheck.cs`). From then on the store is
  asked every 5 minutes (`StoreOutageWatch.cs`). One failed attempt changes nothing; four in a row set
  `failed`, and it asks every 60 seconds until the store answers again. So a later outage shows within
  about 6.5 minutes. Health requests never read the store, however many there are. A long outage logs
  one error and, when the store answers, one information line.
  **On PostgreSQL** nothing asks a store that answers, because that would keep the database awake. A request that
  fails because of the database starts the four attempts instead (`StoreFailureWatch.cs`), so an outage shows only once somebody
  was affected. After `failed` the waits double, from 60 seconds to at most 30 minutes. The first request that the database answers brings
  the next try forward, to within about 10 seconds (`StoreAnswerSignal.cs`); only while nobody uses the app can a repaired database take
  the whole wait to show as `ok`.
- `X-Build`: the commit SHA the API was built from, or `unknown` when the build was not given one
  (`BuildInfo.cs`).
- `X-Backup`, on PostgreSQL: how the app's [own backups](DATABASE.md#backups) are doing.

**Request bodies.** A create, update, import, samples restore, meal plan or shopping list save, or
opening of a shared link must be sent as JSON
(`application/json` or a `+json` type), or it is a 415; where sign-in is required, an anonymous caller
gets the 401 first. Making a link needs no body, but one sent as another type is a 415 too. What follows
does not apply to opening a shared link, where a body that cannot be used is the usual 404. A
body that is not valid JSON is a 400, and so is one with text that is not valid Unicode (half of a
surrogate pair, or bytes that are not UTF-8). A body over its size limit is a 413, and so is an
update whose recipe would be over 1.8 MB as stored; see [DATABASE.md](DATABASE.md#limits).

**Paging the list.** Without `limit`, `GET /api/recipes` returns every matching recipe, as it
always has, with `"continuationToken": null`. With `limit` (a whole number from 1 to 200) it
returns at most that many, newest first, with the same `storage`, `user`, `recipes` and `etags`,
and `continuationToken`: an opaque string to send back as `continuation=<token>` (with the same
`limit` and filters) for the next page, or null at the end. A page can be shorter than `limit`
and still have a next one, and the last page can be empty. The token is checked as untrusted
input: at most 2,048 characters, well formed, and issued for the same user and filters, or the
request is 400. It holds a hash of those, not the user id, and the store reads only the signed-in
user's partition whatever the token says. Cosmos DB pages with the SDK's continuation token, the
local file store by offset (`RecipePageService`, `RecipePageToken`, `CosmosRecipePages`,
`OffsetRecipePages`). Both resume a page part-way through what they read by skipping what was
already returned, so if the list changes between pages (a recipe added, edited, which moves it to
the top, or deleted), a walk can repeat or miss a recipe for each change: a client should
de-duplicate by id, and a recipe edited during a walk may be missing until the next full load.
Over a list that does not change, every recipe comes exactly once. Cosmos DB's token measures
under 200 characters on the emulator, about 250 wrapped (`CosmosRecipePagesTests`); a store token
too long to hand out would be a 503, never a list cut short. PostgreSQL goes on after the last recipe seen, so there only
a recipe that is edited during the walk moves.

**Deleting data.** `DELETE /api/me/data?parts=...` with the header `X-Confirm-Delete-All:
delete-chosen-data` deletes the signed-in user's data named in `parts`:
one or more of `recipes`, `mealPlan` and `shoppingList`, separated by commas, each at most once. An
empty, unknown or repeated name is a 400 and nothing is deleted. `recipes` covers the recipes, the
[deleted ones](#deleted-recipes) still kept, their shared links and the idempotency records. Sharing is ended before the recipes are deleted, so that no link
outlives them, and once more after, for a link made meanwhile. Without `parts` the call does the same as `recipes`, because
a tab opened before the choice existed promised its user only that; its header value is the older
`delete-all-my-recipes`. The wrong value, or none, is a 400 and nothing is deleted. The two values
differ because an older API ignores `parts` and would delete the recipes of someone who chose only the
shopping list; it refuses the new value. The answer has `deletedCount`, the number of recipes this
call deleted, and, when `parts` was sent, `deletedParts`. It is not atomic, and it is safe to repeat:
a second call answers 0. The samples marker stays, so the samples do not come back on the next list. It shares the import rate limit, per address and per user,
and logs only the chosen parts, the counts and a trace id (`UserDataService`, `AccountEndpoints`, `CosmosUserDataEraser`).

### Deleted recipes

A deleted recipe is kept for 30 days with its picture, and its owner can put it back (`DeletedRecipeService`;
what is stored is in [DATABASE.md](DATABASE.md#deleted-recipe)).

- **In the app,** a bar with **Undo** stays for 10 seconds after a delete. The time stands still while the
  pointer or the focus is on it, another message is in its place, or the page is hidden. After that the recipe is
  in the window **Recently deleted** (beside Refresh; on a phone, in the **More** menu), where it can be restored
  or deleted forever. The demo and the local preview without an API have no such window: they hold the last deleted
  recipe in the tab's memory (`src/api/deletedLocal.ts`), and the bar stays until it is used or closed.
- **Delete all forever** names no recipes in its request, so the window reads the list again after the yes. If that
  finds a recipe that was not on screen, nothing is deleted, and the new list is shown and asked about. One that
  another device deletes between this read and the request is still erased unseen (`useRecentlyDeleted.ts`).
- **What ends at once:** the recipe's shared links and its public copy. A restore does not bring them back.
- **How many:** up to 100 recipes, and 20 MB with their pictures. After a delete the oldest make room. If that
  fails, a few too many stay until the next delete, or until their 30 days are over. `full` in the list means that
  there are 100 or that they reach 19 MB.
- **A restore** gives the recipe its old ID, so the meal plan opens it again. If another recipe has that ID by
  now, it gets a new one, always the same for the same deleted recipe, and `newId` is true. The
  [limits](DATABASE.md#limits) still apply: past one it is a 422 whose `code` is `recipes`, `storage` or
  `photos`, and nothing changes. The same restore sent again within 24 hours gets the same answer and makes no
  second recipe.
- **`?undo=true` on a delete** is what the web app sends, because it tells the user that the recipe can be put
  back. A recipe too large to keep is then a 422, and while the switch `DeletedRecipes:Enabled` is off every
  delete is a 409; nothing is deleted. Without it, as an older tab sends it, the delete is for good in both cases.
- **Rate limits:** a restore counts as saving a picture, and removing all of them as an import.
- Somebody else's ID, a malformed one and one that is gone get the same answer.

### Pictures of a recipe

`PUT /api/recipes/{id}/photo` saves the user's own picture. It needs no `If-Match` and no
`Idempotency-Key`: sending the same picture again changes nothing. Saving and removing change the recipe's
`photo`, `updatedAt` and ETag. If the recipe is changed by another request meanwhile, the save is tried
three times, then it is a 409. Removing answers 200 also when there was no picture.

- **What is accepted** (`JpegPhoto.cs`): a baseline or progressive JPEG, grey or colour, of at most 100,000
  bytes and 960 pixels a side. Another content type is a 415, a file over the size a 413, and anything
  else wrong a 400. The API checks the structure of the file and decodes no pixels.
- **What is stored** is a copy with only the parts a decoder needs. The comments, every APPn segment (the
  place a phone took the picture is in one) and all that follows the end of the picture are left out.
  Without them, browsers read one component as grey and three as YCbCr, which is what a canvas writes. A
  file that means something else, RGB or CMYK, is refused, because its colours would change. A colour
  profile is left out too, so a picture that is not sRGB can look slightly different; one that went
  through the web app's canvas is sRGB.
- **Who sees it:** only its owner, unless the site's owner includes their own in a [public recipe](#public-recipes). A shared link shows neither the picture nor that there is one. A recipe
  in a list has the `photo` name, never the picture.
- **When one recipe is deleted,** Cosmos DB moves it and its picture to the [deleted recipes](#deleted-recipes)
  in one batch, both or neither (`CosmosDeletedRecipeStore.cs`), so an API that stops half-way leaves no picture
  behind. A delete for good is one batch too (`CosmosRecipeDeletion.cs`).
- **When samples are reset, or with "delete my data",** and in the local store, the pictures are removed
  last. If that fails, the request fails, nobody can open the picture any more, and the same request again
  removes it, also when the recipe is already gone (`RecipeRemovalService.cs`).
- A 503 from these routes has `Retry-After: 5`; the other routes' 503 has none.
- **Rolling back:** an API older than this feature keeps a recipe's `photo`, but leaves the picture stored when the
  recipe is deleted. So do not roll back behind it.

## Idempotency

A request can reach the server and its reply still be lost. Retrying a create or an import must
then not save it twice.

1. The web app sends an `Idempotency-Key` (16-64 characters) with every create, duplicate and
   import request. A retry, or a second click on the same input, sends the same key. A new
   recipe's key and a duplicate's key are kept until the recipe is saved; an import has one key
   per chunk, kept until the whole file is in. After all recipes are deleted every key is
   forgotten, so saving the same content again is a new action. Keys are only in the page's
   memory, so a reload loses them.
2. The API claims the key by writing an idempotency record **create-only**. Cosmos DB lets only
   one writer create it; the other gets a conflict.
3. What a repeat gets back depends on the record:

   | Record | Response |
   | --- | --- |
   | Completed, same request | The saved recipes as they are now, with `Idempotent-Replayed: true` (a recipe deleted since is left out of a replayed import; a replayed create of a deleted recipe is 404) |
   | Same key, different body | 422 |
   | Still running (under 60 s) | 409; the client retries |
   | Running for over 60 s (abandoned) | Taken over by compare-and-swap, and run |

4. The new recipes' ids are derived from the user, the operation, the key and a hash of the
   request body, and written create-only, so even if the record were lost, a repeat could not
   create a second copy. Because the body is part of the id, reusing an expired key with a
   different body makes new recipes rather than colliding with the old ones.
5. Records expire after 24 hours (Cosmos DB `ttl`). Only a SHA-256 of the key is stored.

Edits and deletes need no key: repeating them is already safe, guarded by `If-Match`.

## Concurrency and race conditions

This section is written for Cosmos DB. PostgreSQL gives the same answers with transactions and row locks:
[how, and in which order](DATABASE.md#transactions-and-locks).

**Two edits to one recipe.** Every recipe has an ETag (Cosmos DB's `_etag`). Edits and deletes
send it as `If-Match`, and Cosmos DB refuses the write if the recipe changed since. The API
answers **412** with the current ETag, and the web app shows a dialog: keep my changes (resend
with the new ETag) or load theirs. If our own retried request is what changed the recipe, the
web app recognises that and treats it as saved.

**Updates without If-Match** re-read the recipe and re-apply the change, up to three times, if
another write lands in between; after that, 409. A recipe deleted in the meantime stays deleted.

**All or nothing.** Imports, sample restores and first-time sample seeding are one transactional
batch in the user's partition. Two first sign-ins at once both try to create the samples marker
in the same batch; one wins, the other writes nothing.

**The per-user cap** (1,000 recipes) counts and then writes, without a transaction, so requests
racing at the cap can pass it by what those requests add. It bounds storage; it is not an exact
quota. The count runs before every create and import; it is one single-partition `COUNT` query.
Measured on the Cosmos DB emulator on 2026-12-21 (emulator figures, not the service's): 2.80 RU at
0 recipes, 3.19 RU at 100 and 3.19 RU at 1,000, one request each. `CosmosCountChargeTests` repeats
the measurement on every emulator run, prints the figures to its test output, and fails only if
the count passes 100 RU.

**The per-user size limit** is 20 MB of recipes (`RecipeStorageLimit.cs`). A create, import, sample restore
or reset, or an update that makes a recipe larger, is refused with a 422 if it would pass the limit, and
nothing is written; an import request is refused whole. A recipe can always be made smaller. The sizes are
added up only when a save holds a recipe over 20 KB, by reading the user's recipes until the answer is
known, so an ordinary save costs nothing extra; an update tried again because the recipe changed meanwhile
adds up again. At most two such reads run at once, for all users together, because each holds pages of
recipes in memory and the plan has 1 GB. One user has one at a time, running or in line, so nobody's saves
can fill the line for others; the per-user turns are 64 slots, so two users can now and then share one. A
check that has waited 10 seconds is given up on with a 429 and `Retry-After: 5`, before anything is
written (`SizeCheckQueue.cs`). The sizes are not
stored, so older recipes count too. A size is that of the JSON sent to the store, which writes a letter
outside ASCII as six characters, so Cyrillic or Japanese text counts for two to three times its UTF-8 size;
what Cosmos DB itself keeps has not been measured. This limit is soft as well: small recipes saved after
large ones are not refused, so an account can reach about twice the limit, and requests racing at it can go
over by what they save. A repeat with an idempotency key whose recipes are already saved is not refused,
and a refused save frees its key.

**Local file store.** A lock per file serialises each read-modify-write, and every write goes to a
temporary file that then replaces the real one.

**In the web app.** A save, a quick update, a duplicate, an import or a restore cannot be started
twice while it runs. Edit waits for a quick update (favorite or rating) of the same recipe, so the
form opens on the version that update saved and is not refused because of the user's own click. Each
list load carries a sequence number, and each session a generation counter, so a slow reply that
arrives after a newer one, or after sign-out, is dropped rather than shown. Requests are tied to
their session too: `authenticatedFetch.ts` checks it before asking for a token and before every
attempt, so a request that outlives a sign-out is never sent as the next user. When a session ends,
by sign-out or expiry, one clean-up (`useSessionEnd`, called in `App.tsx`) closes everything left
open and resets search, filters and sort order, and actions still running stop counting as busy for
the next user (`useSessionRuns`). An expiry ends the API layer's session as well, so running
requests and renewals are refused as after a sign-out, but opens no Microsoft sign-out window.

## Cancellation and timeouts

**Server.** Every endpoint passes the request's cancellation token down to Cosmos DB, to body
reading and to the file store, so a request the client abandons stops work. Four steps
deliberately ignore cancellation, because finishing them is what keeps the data consistent:

- Ending the sharing of a recipe that was just deleted, or of samples that were just reset, so no share
  records are left behind.
- Removing the picture of such a recipe, so none is left without one.
- Releasing an idempotency claim after a failed or cancelled save, so the client's retry can
  proceed.
- Marking a claim completed after the save succeeded, so a hang-up does not leave it pending.

If the last two fail, a pending claim counts as abandoned after 60 seconds and can be taken over.
When the store is too busy or unavailable to mark the claim completed, the recipes are already
saved, so the request still answers with them and the API logs a warning. A repeat with the same
key gets 409 until the 60 seconds are up, then a replay of the saved result. The one exception: if
the user has deleted the saved recipes by then, that repeat saves them again.

**Web app.**

| Timeout | Value | Where |
| --- | --- | --- |
| One request attempt | 30 seconds | `src/api/retryPolicy.ts` |
| Attempts per request | 3 | same |
| Waiting for a sleeping API | 90 seconds, checked every 2-15 seconds | `src/api/apiWakeup.ts` |
| Sign-in pop-up | 5 minutes | `src/api/entraClient.ts` |

The sign-in screen does not wait for the API. Loading the page, except as the demo, sends one health
check in the background, which starts waking a sleeping API while the user signs in. If the API is still asleep
when the Microsoft pop-up finishes, the web app waits then, up to the 90 seconds above, and says
so; if it does not answer, sign-in stops with a message.

MSAL cannot see that the user closed the pop-up, and goes on waiting for the 5 minutes above. So after 5
seconds the sign-in screen offers "Start again", which opens a new pop-up. Only the latest sign-in can
sign anybody in (`signInWithEntra`): one finished in an earlier pop-up is ignored.

The same holds for the pop-up that renews a sign-in, which any request can be waiting for while its form or
dialog is locked. All requests share one such pop-up (`authRenewal.ts`), and after 5 seconds one dialog over
the whole app (`RenewSignInDialog`) offers to open the window again or to go back. Going back ends the
waiting requests with a `SignInNotRenewedError`: they are not sent, or not sent again after a 401, and what
was typed stays. A late answer from a pop-up that was given up sends nothing, and another account's sign-in
is removed again. After going back, no window opens until the user asks for something, which is a request
right after a click or submit, or a chosen import file, or until a renewal has worked. So what the app does
by itself before that, such as reading the list again or saving the shopping list, does not bring the window
back.

When the browser blocks that pop-up, the requests wait too, and the same dialog opens at once: a click on
"Open the window" may open it, and the requests then go on. If it is blocked again, the dialog stays. The
pop-up is also tried when MSAL's hidden frame gets no answer. A renewal that fails because of the network
still sends the request without a token, which ends in a 401.

After a timeout or a dropped connection, the web app retries only requests that are safe to
repeat: `GET`, `PUT` and `DELETE` (by HTTP method; edits and deletes also carry `If-Match`), and
creates and imports that carry an idempotency key. A 502, 503 or 504 is retried on the same
terms. A 429 is retried for any request, because on this API resending one cannot apply it twice.
Usually it did no work: the rate limiter runs before the endpoint, and a throttled write saved
nothing. Delete-all can answer 429 after doing work, because it can stop part-way; it is safe to
resend, and the resend deletes what is left. A 500 is never retried. Loading the recipe list is
cancelled (request and retry waits) when a newer load starts, when delete-all succeeds,
on sign-out and when the list goes away. An import is cancelled the same way when the session
changes or the app closes, and so are loads of the meal plan, the shopping list and a shared recipe
that are no longer needed. Other requests are not cancelled; a reply for an earlier
session is dropped instead. A 404 on a resent `DELETE` counts as our own earlier delete only if an
earlier attempt could have reached the endpoint (no answer, or a 502/503/504); after only 429s
the recipe was deleted elsewhere, and the user is told.

## Failures and retries

| Store says | API returns | Web app does |
| --- | --- | --- |
| Throttled (429) | 429 with `Retry-After` (after one SDK retry of at most 5 s) | Waits `Retry-After` and retries; if the server asks for more than 10 s (60 s for an import, the length of the rate-limit window), gives up and shows the error |
| Timeout or unavailable; also no answer to a call within 20 seconds, a failed lookup of the database's address, or no credential for it | 503, on the photo routes with `Retry-After: 5` | Retries with capped, jittered backoff, if safe to repeat |
| Anything else | 500, logged | Shows the error; no retry |

**The 20 seconds** (`CosmosCallLimit.cs`) are there because the web app gives a request 30. Left to itself,
the SDK goes on for 30 to 37 seconds when the data connection is refused or dropped, and for about 250 when
the lookup of the data's address fails (measured with a fake front end, December 2026). The limit is for one
call to the database, or one page of a longer read, not for the whole request: reading a long list is not cut
off while each page comes in time, and a request that makes several calls can take longer than 20 seconds. A
write that ran into the limit may still be stored. Sending it again is safe, as after a lost answer. The log
names only the type of the fault: a missing credential is an error, because it may last until somebody mends
the managed identity, and the rest are warnings. PostgreSQL has the same limit (`PostgresCallLimit.cs`) and the same answers; a
refused password is logged as the error that a missing credential is.

Rate limits are per client address: 120 requests a minute, and 10 imports or restores a minute.
They protect F1's daily CPU quota. The address limit runs before sign-in, so a flood is refused
before any token is checked. A second limit, with the same budgets, runs after sign-in and counts
per signed-in user (the `oid` or `sub` id), so one account spread over many addresses gets no
more than one address would. A request needs budget left under both; anonymous requests are
held to the address limit alone. Both answer with the same JSON 429 and `Retry-After`, and the
user id is only an in-memory counter key, never logged. Settings: `RateLimiting:PermitsPerMinute`,
`ImportsPerMinute`, `UserPermitsPerMinute`, `UserImportsPerMinute` (`RateLimitingSetup.cs`).

Opening shared links has two more limits, because it needs no sign-in: 30 a minute per address
(`RateLimiting:SharedPermitsPerMinute`) and 120 a minute for everyone together
(`RateLimiting:SharedPermitsPerMinuteInTotal`). Requests refused for their address do not count towards
the total. A burst from many addresses can still use up the total, and then shared links answer 429
for everyone until the minute is over; the rest of the app is not held to that limit.

Reading public recipes and their photos has two of the same kind: 60 a minute per address
(`RateLimiting:PublicPermitsPerMinute`) and 600 for everyone together
(`RateLimiting:PublicPermitsPerMinuteInTotal`). Once the total is used up, the demo shows only what it already has.

Saving pictures has a limit of its own, 30 a minute per address and per user (`RateLimiting:PhotosPerMinute`,
`UserPhotosPerMinute`), because each writes up to 133 KB to the store at once. Making a recipe public, changing where it is public and restoring a deleted one count towards it too. These requests, and the ones
that load a picture, count towards the 120 a minute as well.

One user can also have at most 4 recipe lists (`GET /api/recipes`, paged or not) running at the
same moment (`RateLimiting:UserConcurrentLists`), because a list without `limit` holds every recipe
the user has in memory. One more gets the same JSON 429, with `Retry-After: 1`. The web app loads
its pages one after another, so it uses one per open tab.

Updates (`PUT /api/recipes/{id}`) have a cap of the same kind: at most 16 running at once per user
(`RateLimiting:UserConcurrentUpdates`), because each can hold a body of up to 1 MiB in memory. One
more gets the same 429 before its body is read, and the web app sends it again after a second. Saves
of the meal plan and the shopping list count towards the same 16. For recipes, a tab has at most one form save and one favorite or rating change per recipe in flight, so reaching
16 takes a run of quick clicks on many recipes while the store is slow. A body's buffer starts at
16 KiB and grows as bytes arrive, so a request that has sent little holds little
(`JsonBodyReader.cs`).

### Daily byte budgets

F1 sends at most 165 MB a day; past that, Microsoft's documentation says, every request gets a 403
until midnight UTC (whether Azure enforces it on this Linux app was not tested). The rate limits count
requests, not bytes, so the API also counts what it sends per UTC day and refuses requests before the
app gets there (`DailyByteBudget.cs`):

| Budget, MB per UTC day | Refuses new requests at | Cuts a running answer at |
| --- | --- | --- |
| Recipe lists, per user | 25 | 30 |
| Own pictures, per user | 25 | 30 |
| Other answers to a signed-in user, per user | 15 | 20, reads (`GET`) only |
| Shared links, per address | 3 | 5 |
| Shared links, in total | 30 | 35 |
| [Public recipes](#public-recipes) and their photos, per address | 4 | 6 |
| Public recipes and their photos, in total | 20, photos already at 16 | 25 |
| Whole app | 80 for pictures, 110 for lists, shared links and public recipes, 150 for other signed-in answers | 155, all but saves |

- A refusal is a JSON 429 with `Retry-After` set to the seconds until midnight UTC. A cut closes the
  connection, so the client sees a failed request, not a short answer; the next one gets the 429.
- The answer to a save is never cut, because the save would look failed. Reads are, because nothing
  caps how many one user runs at once: a minute's 120 large recipes would otherwise all get in before
  any was counted. The answers to saves already running can still go past the limit.
- Pictures stop first for the whole app, so that loading them cannot use up the lists' share.
- Never refused: health, the auth status, deletes (a picture's too) and ending the sharing of a recipe. Everything counts
  towards the app's total, these included.
- Counted as sent, after compression, plus 400 bytes per answer for headers. TLS and HTTP framing are
  not counted; the gap between 155 and 165 leaves room for them and for saves already running.
- Still possible: three accounts, or one person without an account sending about 236,000 requests (at
  466 bytes per answer), can use up a day's lists for everyone, while deletes and health keep working.
  Errors and refusals are never cut, so about 372,000 such requests in a day would reach Azure's own
  limit.
- The counts are in memory, for at most 10,000 users and 10,000 addresses; callers after that share one
  count. A restart sets them back to zero, and so does F1 unloading the idle app, while Azure's own
  count goes on. They therefore make running out much harder, not impossible.
- When a budget runs out the API logs one line with the budget's name, never whose it is. While the whole
  app's limit for lists and shared links is spent, `/api/health` also says `"limited"`, so that the uptime
  monitor alerts. Anyone can read that, but it tells nothing about a user.
- On PostgreSQL there is a second count, of what is read from the database
  ([limits](DATABASE.md#limits-for-neons-free-plan)).
- They hold on App Service only, unless `DailyBytes:Enabled` says otherwise. The other settings are in
  the `DailyBytes` section of `appsettings.json`; a value that is not positive, or a cut below its
  refusal, stops the API at startup.

### Daily limits for reading PostgreSQL

On PostgreSQL the API also counts the bytes that arrive from the database, for everybody together (`DatabaseTraffic.cs`) and for each
signed-in user, or each address that opens shared links (`CallerTraffic.cs`). One caller is refused first, with a 429: a user's reads, and later the
saves too. So one user's reads and saves do not end the photos and lists of the others, which stop with a 503 only at the limits for everybody. Opening shared links
has a part of its own. What a request reads is known only when it is over, so until its answer starts, the most that it can read
(`DatabaseCost.cs`) is kept free for it. When there is no room for the next request of the same user, or of all visitors together, it waits its turn for up to
20 seconds and then gets a 429 with `Retry-After: 2` (`CallerTurns.cs`). Deleting recipes, **Delete My Data** and turning off links or
publications are neither refused nor kept waiting (`NeverRefused.cs`). The numbers, and what can still go wrong:
[DATABASE.md](DATABASE.md#limits-for-neons-free-plan).

**Mark files.** To read less, each process keeps the public recipes and the list of shared links in memory, for up to 12 and 24 hours. A change made
by another process, such as the old version beside the new one during a deploy, must still be seen. So whoever changes a public recipe or
makes a link writes the time into a small file on the disk that all instances share (`public-recipes.changed` and `share-links.changed` in
`/home/data/recipevault`, `FileChangeMark.cs`), and the others read it before they rely on what they have. When the file cannot be used,
the database is asked more often. One gap is left: a process that can still read an old file, which the other can neither write nor remove, does not learn of
the change until its 12 or 24 hours are over.

### The client address

The client address is the rightmost `X-Forwarded-For` entry, the one App Service's front end
appends. An IPv4 client is counted per address; an IPv6 client per /64 prefix, because one host
usually holds a whole /64 and can pick a new address in it for every request; an IPv4-mapped
IPv6 address counts as the IPv4 client it is (`ClientAddressKey.cs`). If the header arrives but
is not trusted, or is trusted on App Service but an `/api` request arrives without it, the API
logs one warning (`ProxyConfigurationCheck.cs`): the first makes every caller share one budget,
the second means something reached the app around the front end and could forge the header.

## Security

- **Identity** comes only from an Entra access token whose signature, issuer, audience, lifetime
  and `recipes.access` scope check out. The user id is the token's `oid` claim (or `sub`); a token
  with neither is refused. No header a caller can set is trusted.
- **Token renewal and sign-out:** if a renewal pop-up comes back with a different account, the web
  app refuses its token, does not send the request and tells the user. If signing out of Microsoft
  fails, the sign-in screen says that the Microsoft account may still be signed in on this browser.
  After an expired session it says the same about a shared computer.
- **The stored sign-in** is removed from the tab when the user signs out (before Microsoft's window
  opens, so a blocked window changes nothing), when the session expires, when Microsoft no longer
  accepts it, and when the stored data is damaged. An account that finishes in a window that was given
  up, in a renewal meant for somebody else, or after sign-out is removed again at once. Only the
  account that was accepted (MSAL's active account) is resumed after a reload. When it
  cannot be resumed for now (the API or Microsoft does not answer), it stays stored, and the page says
  so and offers only "Try again" and "Sign out". Signing out also ends the duplicates of that tab that
  are running RecipeVault at that moment: they share the sign-in's random id, which is all that is sent
  between tabs. A duplicate that is asleep, shows another page or is restored later is not reached and
  may stay signed in. A tab with a sign-in of its own is left alone.
- **Isolation:** a signed-in user's queries, reads and writes are scoped to that user's partition, so
  one user cannot reach another's recipes. The exception is a recipe its owner has shared: whoever has
  the link can read that one recipe ([Sharing](#sharing-a-recipe-by-link)). The site's owner can also make
  copies of their own recipes [public](#public-recipes). A user id in the form of a lookup's partition
  (`share:...`), or that names the public recipes' partition, is refused at sign-in.
- **Secrets:** the API has one, the connection string with the database password, in its app settings. Neon's free plan can
  limit no addresses, so that password is all that keeps others out. With Cosmos DB it has none: that account's keys are
  disabled and the API uses its managed identity. Deploys use GitHub OIDC; the one deploy token lives in a secret on the
  `production` environment, which only `main` can use. No secret is in the
  repository. See the [README](../README.md#secrets-checklist) and
  [what to do when the password leaks](#when-the-database-password-leaks).
- **Input:** sizes, counts, ranges and link schemes are checked at the API boundary; request
  values are sanitised before logging; the web app has no HTML-injection sinks (enforced by a
  test) and a strict Content-Security-Policy.
- **Response headers:** every API response, errors included, has `X-Content-Type-Options: nosniff`, so a
  browser never takes the API's JSON for a page or a script. The API sends no
  `Strict-Transport-Security`: App Service already redirects plain HTTP, and browsers reach the API only
  from the web app's HTTPS page (`SecurityHeaders.cs`).
- **The local sign-in bypass** needs the Development environment, an explicit setting and no
  Azure host, all three.
- **No local file in Azure:** on App Service (`WEBSITE_SITE_NAME` set) without a configured
  database, the API refuses to start rather than keep recipes on the instance's disk.
  The same `AppServiceHost` check decides both this and the bypass.
- **Compression and BREACH:** responses are compressed over HTTPS too. BREACH needs a request
  that carries the victim's credentials automatically (cookies) and a secret in the response;
  the API is signed in with a bearer token the web app's script sends, and has no cookies. The one
  response that holds a secret, a new shared link's token, is left out of compression
  (`CompressionSetup.cs`). A cookie-authenticated endpoint or another response with a secret
  would have to be left out too.

Report a vulnerability through [SECURITY.md](../SECURITY.md).

## When an account is compromised

The app holds no passwords, so a compromised account means someone else can sign in as the user,
or holds a token of theirs.

**What an attacker could have done:** anything the user can do to their own recipes — read and
export them all, edit or delete them, import new ones up to the per-user limits (1,000 recipes, 20 MB),
and make links to them. The same goes for the meal plan and the shopping list, which cannot be shared.
Not another user's data. A link the attacker made keeps working after the sessions are revoked, so once
the account is back, the user should choose **Account > Stop All Sharing…**, which ends every link at
once. Recipes the attacker deleted can be put back from **Recently deleted** for 30 days, unless they were
removed there too or there were more than it keeps.

1. **Stop new sign-ins and token renewals.** In the Entra admin center for the External ID
   tenant: **Users > (the user) > Revoke sessions**, or Microsoft Graph
   `POST /users/{id}/revokeSignInSessions`. That invalidates the user's refresh tokens, so the web
   app's silent renewal fails and a new sign-in is needed. Then reset the user's password or
   sign-in method, or block sign-in (in the admin center, or Graph: set `accountEnabled` to
   `false`).
2. **Know what revocation does not do.** The API checks each token's signature and lifetime (with
   60 seconds of clock skew), but does not look up revocation, so an access token already issued
   keeps working until it expires. How long that is depends on the tenant; see Microsoft's
   [access token lifetime](https://learn.microsoft.com/entra/identity-platform/access-tokens#token-lifetime)
   docs. The browser keeps the tokens in the tab's `sessionStorage` until sign-out or until the tab is
   closed.
3. **Repair the data.** Everything the user owns is in their partition: `/userId` is the token's
   `oid` claim, or `sub` if a token had no `oid`, so look under whichever the user's data was saved
   with. Continuous backup restores the **whole Cosmos DB account** to any point in the last 7
   days, **into a new account**. Then:
   - Create the restored account in the app's one resource group (`rg-recipevaultapp`), never a
     second group.
   - It is billed: a subscription gets only one free-tier account, and the app's own Cosmos DB account has it.
   - Copy back **only that user's partition**, so other users' changes since then are not rolled
     back.
   - Delete the restored account once the copy is done.

   The delete lock stops the Cosmos DB database itself being deleted.

   All of this step is for Cosmos DB. On PostgreSQL, which the live app uses, restore the app's
   [own backup](RESTORE.md#restore-the-postgresql-database-from-the-apps-own-backup) into a new, empty database, and copy back
   only that user's rows (`partition` is the user's ID). There is no tool for copying one user's rows.
4. **Contain abuse while it happens.** Per-address and per-user rate limits, the 1,000-recipe cap and the
   20 MB size limit bound what one client can do; the 1.8 MB batch limit bounds one import.

**Signing keys** rotate automatically: Entra publishes them, and the API's token handler fetches
a new key when it sees one it does not know. **Cosmos DB keys** do not exist, so there is nothing
to rotate.

## When the database password leaks

*Not rehearsed.* Whoever has the connection string can read, change and delete every user's
data, from anywhere. They cannot change or drop the table, but they can change the password of the app's role. Act at the
first suspicion. The same steps with every button named: [NEON-SETUP.md, part 7](NEON-SETUP.md#7-change-the-password-or-act-on-a-leak).

1. **Set a new password** for the role, as the database's set-up user: `ALTER ROLE recipevault_app LOGIN PASSWORD '...'`. Use a
   long random one. Keep it out of the repository, logs, chats and your SQL tool's history. Neon's **Reset password** does
   the same without the command (*not tried* for this role). The old one stops working for new
   connections, and the API answers 503 until step 3 when it has to connect again.
2. **Restart the compute in Neon's console at once.** A new password does not end sessions that are already open; this does. Until then
   an intruder's open session could still change data, and even the password.
3. **Put the new connection string** into `Postgres__ConnectionString` on the API web app, in the Azure portal. Saving restarts the
   API.
4. **Check** that `/api/health` says `X-Store-Check: ok` (up to 77 seconds after the restart), then sign in and open a recipe. If the API's log
   says `28P01` (wrong password), somebody may have changed the password between steps 1 and 2, or the string has a slip in it: do steps 1 to 3 once more.
5. **Find out how it leaked,** and what was done with it. Users' recipes and IDs must be taken as read. If data was changed, see
   [RESTORE.md](RESTORE.md#restore-the-postgresql-database-from-the-apps-own-backup). People with the Owner or Contributor
   role in Azure, and the GitHub deploy identity, can read the setting, so check those too.

If the password of the **set-up user** or the Neon account itself leaked, change that first: they can do everything.

## Deployment

| Change | Runs |
| --- | --- |
| API code (`server/`, not tests, tools or docs) | CI once, CodeQL and secret scan; CI's Deploy API job runs after its checks pass |
| Web code (`src/`, `public/`, the HTML pages, build files) | CI once, CodeQL and secret scan; CI's Deploy web job runs after its checks pass (and after Deploy API, if the API changed too), then smoke-checks the live site |
| Tests, `e2e/`, `server/tools/`, `ci.yml`, `backup-alert.yml` | CI, CodeQL and secret scan (the two workflows also run actionlint); nothing deploys |
| Docs, `LICENSE`, `.gitignore` | Secret scan only |
| Bicep templates, `infra/bicepconfig.json` | Bicep lint and secret scan (lint fails on any warning, or if a pinned Cosmos DB value changed: no default expiry, partition key `/userId`, 1,000 RU/s cap); for `main.bicep`, the Setup script tests too |
| `infra/main.bicepparam` | Setup script tests, and what the row above says |
| `infra/cosmos-indexing-policy.json` | CI, Bicep lint and secret scan; nothing deploys |
| PowerShell scripts | Setup script tests (`setup-scripts.yml`) and secret scan. The same tests also run when the PostgreSQL SQL files, `server/tools/RecipeVault.Restore/`, `server/Directory.Build.props`, `server/global.json` or `scripts/postgres-tests.sh` change |
| Local-only config, `dependabot.yml` | Secret scan only |
| `scripts/*.sh`, `scripts/*.py` | CI and secret scan (CodeQL does not scan them) |
| `deploy-api.yml` / `deploy-web.yml` | CI, CodeQL, actionlint and secret scan; that deploy runs after CI's checks |
| Another workflow | CodeQL, actionlint and secret scan (`bicep-lint.yml` also runs itself) |

CI is the only workflow that deploys, so a push runs the checks once, never once per deploy.
When a push changes both parts, the web app deploys only after the API deploy succeeds, so the site
never goes live ahead of the API it needs. When only the web app changed, it still waits for the PostgreSQL and
Cosmos DB jobs to finish or be skipped, but deploys even if one failed.
`scripts/deploy-targets.py` decides which part a push deploys, counting changes from the last
successful CI push run on `main`. Right before deploying, each deploy fails if a newer commit has
already passed CI on `main` (`scripts/deploy-guard.py`), so re-running an older run cannot put
older code over newer code. The API deploy also fails, before it changes anything, if the web app is
set to another .NET version than the build needs (`scripts/runtime-guard.py`), because that build
could not start there. Both deploys run in the `production` environment, which only `main`
can deploy from. There is no manual approval step. A manual deploy or redeploy is a CI run with
**deploy** set; re-running an earlier run is not a redeploy (setup.md says why). The API deploy
signs in with OIDC; the web deploy still uses the Static Web Apps deployment token, a long-lived
secret, because the deploy action takes no Azure sign-in token (rotation
steps are in setup.md). Setup and the workflows are in [setup.md](setup.md).
