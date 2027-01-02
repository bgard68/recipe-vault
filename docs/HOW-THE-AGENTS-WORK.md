# How the agents work

[Back to the main README](../README.md)

RecipeVault is built by Claude agents, each with one job, and directed by the owner. This page says who they are, how a
change goes from an idea to the live site, which commands they run, how they attack the app, and what they found in the
work on public recipes, the sign-in fix and Recently deleted (31 December 2026 and 1 January 2027).

The other parts of the story are in [Lessons learned](LESSONS-LEARNED.md):
[tags and pasted recipes](LESSONS-LEARNED.md#who-did-what-tags-pasted-recipes-and-pictures),
[the move to PostgreSQL](LESSONS-LEARNED.md#who-did-what-the-move-to-postgresql) and
[after the move](LESSONS-LEARNED.md#who-did-what-after-the-move).

Jump to: [process](#how-a-change-is-made) · [roles](#the-roles) · [commands](#the-commands-they-run) ·
[attacks](#how-the-app-is-attacked) · [who did what](#who-did-what-public-recipes-sign-in-and-recently-deleted) ·
[problems, fixes and prevention](#what-they-found) · [what went wrong](#what-went-wrong-in-the-work-itself) ·
[what to take from it](#what-to-take-from-it)

What is said here of a fix can be checked in the code and the tests it names. Who did what, the commands and the numbers of
tries come from the agents' own reports and records, which are not in this repository.

## How a change is made

1. **Design first.** For a large change, a database engineer, a security engineer and a UI/UX designer say how it should
   work before code is written. Their answers become a written contract.
2. **Build in parts.** Each builder gets files of its own, so that no two write in the same file.
3. **Review.** Somebody who did not write the code reads it, and breaks it on purpose in a copy to see whether a test fails.
4. **Attack.** A red team attacks the running app, on the developer's computer only.
5. **Fix, then attack the fix.** The same reviewer looks again.
6. **Test everything together.** Parts that pass alone can fail together.
7. **Rules review.** The exact staged change is checked against the owner's standing rules.
8. **Commit gate.** A DevSecOps reviewer accepts or rejects that exact change. A Git hook refuses a commit without the
   approval, and scans for secrets itself.
9. **The owner says yes** to the commit and the push. No agent can say it for them.
10. **GitHub checks again,** on Linux. A change is merged only when its checks are green and CodeQL has no open alert.

## The roles

| Role | Asks | Can stop a change |
| --- | --- | --- |
| Coordinator | Who does what, and do the parts fit? | Yes |
| Builder | Does it do what the contract says? | Stops and asks when the contract is wrong |
| Senior engineer | Is the code right, and would a test notice if it were not? | Yes |
| Senior database engineer | Can data be lost or doubled, and what does it cost? | Yes |
| Senior UI/UX designer | Does the owner understand it, on a phone, with a keyboard, in the dark? | Yes, for all that is visible |
| Security engineer | Who could misuse the design? | Yes |
| Red team | Can I break in, see others' data, or use up the free plan? | Yes |
| QA | Do the tests catch a fault that I put in? | Yes |
| Rules reviewer | Is every standing rule kept, and every claim proven? | Yes; the owner decides |
| DevSecOps gate | Are there secrets, personal data or an unsafe step in exactly this change? | Yes; without it there is no commit |

## The commands they run

These are here for the record; the owner does not need them. They are the usual ones, without folders and names. About 5,000 commands were run by the 73 agents that the two work
sessions of 31 December to 1 January started.

| For | Command |
| --- | --- |
| What is changed | `git diff --cached`, `git diff --cached --stat`, `git show`, `git log` |
| The exact change that is approved | `git write-tree` |
| Line endings | `git ls-files --eol` |
| A copy to break or attack | `git archive HEAD \| tar -x -C <copy>` |
| Types and code style | `npx tsc --noEmit`, `npx eslint src` |
| Web tests | `node --import ./test/support/register.mjs --test "test/**/*.test.mjs"` |
| Browser tests | `npx playwright test e2e/recentlyDeleted.spec.ts` |
| Server tests | `dotnet test tests/RecipeVault.UnitTests`, `dotnet test tests/RecipeVault.ApiTests` |
| One group of tests | `dotnet test tests/RecipeVault.ApiTests --filter "FullyQualifiedName~UnreadableTokenTests"` |
| A real server to attack | `dotnet publish src/RecipeVault.WebApi -c Release`, then started on this computer |
| A database to throw away | `docker run -d -p 127.0.0.1:55991:5432 -e POSTGRES_PASSWORD=localtest --tmpfs /var/lib/postgresql postgres:18` |
| Is a tool really running? | `docker ps`, `docker logs <container>` |
| Set-up scripts, with stand-ins for Azure | `pwsh -NoProfile -File scripts/test_provision_azure.ps1` |
| Secrets | `gitleaks git --staged --redact --no-banner -v .`, `gitleaks dir . --config .gitleaks.toml --redact` |
| Workflows | `docker run --rm --network none -v <repo>:/repo:ro -w /repo rhysd/actionlint:1.7.12 -no-color` |
| Why a run on GitHub failed | `gh run view <run> --log-failed` |
| Open CodeQL alerts | `gh api 'repos/{owner}/{repo}/code-scanning/alerts?state=open' --jq 'length'` |

## How the app is attacked

**Rules of the attack:** only on the developer's computer, with made-up accounts and recipes, in a copy of the code. Never
the live site, real Azure, real sign-in accounts or GitHub. The red team changes nothing in the repository; it reports.

**How it goes:** read the code and its limits, copy it, write attacks as tests or small scripts, run them, correct the
attacks that were wrong themselves, report with the steps to repeat each finding, and attack again after the fix.

The red team made the attacks down to "Use up the free plan". Independent QA attacked the set-up script. The last two rows
are from the move to PostgreSQL, mostly by the security engineer.

| Attack | What was tried | Result |
| --- | --- | --- |
| Get in without a right | 21 kinds of forged sign-in token: wrong issuer, audience, key, algorithm or claim | Refused |
| Unreadable tokens | 93 shapes made by hand and 18,000 changed at random | At first a server error ([lesson 92](LESSONS-LEARNED.md#92-an-unreadable-sign-in-token-was-logged-as-a-server-fault)); after two fixes, none |
| Route tricks | 28 odd addresses, other methods, trailing dots and slashes | No way in. In a later attack, a delete address without its ID emptied the sender's own list (finding 13) |
| See or change others' data | Another user's recipe, photo and deleted recipe, and 25 shapes of ID | Nothing seen or changed |
| Hostile text | Damaged and oversized requests to the server; 3,000 rounds of hostile answers to the web app | No crash and no bad value accepted |
| Many at once | Delete, restore and Delete My Data at the same moment, 140 rounds in all | Nothing doubled, lost or left behind |
| Two devices | 150 rounds of several presses each, while a second device changed notes and photos | 279 times something was published and 33 times it was refused; none with notes or a photo that were not ticked on the screen |
| Change of user | Another person signs in while an action still runs | Nothing more was sent |
| Use up the free plan | Processor time per request, and database cost | Findings 1 and 12 |
| Set-up script | Live settings changed at every question, each call made to fail in turn, look-alike letters; 215 cases, then 308 | Rejected the first time, then accepted ([lesson 94](LESSONS-LEARNED.md#94-the-set-up-script-could-open-a-blocked-link-again)) |
| Free plan of the new database | One account searches a large collection again and again; answers are left unread; the network falls silent | Lessons [97](LESSONS-LEARNED.md#97-a-refused-change-read-the-whole-recipe), [98](LESSONS-LEARNED.md#98-answers-that-nobody-read-kept-others-waiting) and [100](LESSONS-LEARNED.md#100-one-call-to-a-silent-database-took-26-seconds) |
| Backups | A backup cut short, a locked file, a restore stopped half-way | A cut-off backup counted as good. Corrected before the move |

**Not tried:** the real Azure, real sign-in tokens, Safari and a real phone.

## Who did what: public recipes, sign-in and Recently deleted

30 of the 73 agents worked on this. Several had the same role at different times; they share a row here. The last reviews of Recently
deleted, and the approval of its commit, were done by agents of the next session, which also made the move to PostgreSQL.

| Agent | Did | How | Found or corrected |
| --- | --- | --- | --- |
| Senior database engineer | Designed how public and deleted recipes are stored, and approved the stores | Read the code and Microsoft's pages; compared its estimates with measured costs | Findings 2 and 3, and [lesson 95](LESSONS-LEARNED.md#95-delete-my-data-left-links-open-while-it-erased) |
| Senior UI/UX designer | Specified the Manage demo page, Undo and Recently deleted; reviewed each part | Used the app in a browser at four widths, light and dark; measured contrast; drew two designs and chose one | Findings 8 to 11 |
| Server builders | Wrote the rules, the stores and the routes | The same contract tests on every store; broke their own safeguards one by one | One of them found that the contract contradicted an existing test, and asked instead of changing the test |
| Web builders | Wrote the data part, the windows and the Manage demo page | Tests with the app rendered, then a real browser | Findings 15 and 16 |
| Builder who made room in `App.tsx` | Moved views out before anything was added | Ran all web tests on a clean copy | **First try rejected by a test,** which guards that Delete My Data waits for every write. The code was moved back, and the test stayed as it was |
| Set-up and docs builder | Wrote the script's new options, the privacy page and the docs | Stand-ins for Azure, GitHub and Microsoft Graph | Corrected what QA and security found in the script |
| Senior engineers | Reviewed the server, the web data and the owner's screens, up to four rounds each | Repeated each fault in a copy, and put in 20 to 27 faults of their own per part to see which ones a test caught | Findings 4 to 7 |
| QA | Checked the worth of the tests | Put faults into a copy and ran the tests | Five faults that no test noticed, and no fault in the app itself. Tests were added |
| Independent QA of the script | Attacked the set-up script | 215 cases of its own, then 308 | Lesson 94, and four smaller faults. Rejected it once |
| Security engineer | Designed how the owner is recognised; reviewed the server, the web app and the release plan | Read the whole change; tried the script's parts with stand-ins | Findings 17 and 18 |
| Red team | Attacked the server, the web app and the sign-in fix | See above | Findings 1 and 12 to 14. Rejected the first sign-in fix |
| Rules reviewer | Checked each change against the owner's rules | Read the exact staged change, and compared numbers with the logs, and named those it could not check | Findings 19 and 20, and a speed figure in a commit message without a saved measurement. It was measured again |
| DevSecOps gate | Decided on each commit | Secret scan, the staged change, the test logs | Accepted public recipes and the sign-in fix. For the second one, Claude Code's own guard did not let it write its approval. Nobody went around that, and the commit waited |

## What they found

All of these are corrected. Number 1 was older and already live; the others were corrected before the release.

| # | Problem | Found by, and how | Fix | What prevents it now |
| --- | --- | --- | --- | --- |
| 1 | An unreadable sign-in token gave a server error, and cost more processor time than other bad tokens | Red team, by sending damaged tokens | [Lesson 92](LESSONS-LEARNED.md#92-an-unreadable-sign-in-token-was-logged-as-a-server-fault) | `UnreadableTokenTests` |
| 2 | In the design, a failure to read the public recipes would have broken the list of accounts that do not need them | Database engineer, reading the design | They are read only for an account that has no samples yet | `PublicSampleSeedingTests` |
| 3 | In the design, a recipe deleted while publishing was switched off would have left its public copy behind | Database engineer, reading the design | The copy belongs to its owner's ID, not to the setting | `PublishedRecipeRemovalTests` |
| 4 | A removed recipe could stay public for up to 10 minutes, when its delete timed out but was done after all | Senior engineer, with a test that lets the delete arrive late | The list in memory is dropped also when nothing is left to delete | `PublishedRecipeRemovalTests` |
| 5 | An old demo tab brought back old recipes and lost a visitor's rating | Senior engineer, with two tabs | A tab does not put its older list over a newer one | `publicRecipesShown.test.mjs` |
| 6 | Update could publish notes that were changed on another device and never shown | Senior engineer, with two devices | The list is read again, and the server compares the notes with those shown | `manageDemo.test.mjs`, `PublicationServiceTests` |
| 7 | "Add to mine" on a second device added every recipe twice | Senior engineer, with two devices | The recipes are read again first | `manageDemoAdd.test.mjs` |
| 8 | A double-click on Remove removed two recipes | Designer, by double-clicking | At first a question, then a switch instead of the button | The button is gone |
| 9 | Results of a press appeared off the screen | Designer, in a browser | The result is shown in the row | `manageDemo.test.mjs` |
| 10 | "Not restored" was shown when nobody could know | Designer, reading the code | Other words when the outcome is not known | `recentlyDeleted.test.mjs` |
| 11 | On a phone, the message of a failed Undo could cover the button it asked for. It would also have been printed | Designer, in pictures of the app and the code | Hidden while a window is open, and never printed | `actionBar.test.mjs` |
| 12 | One user who emptied Recently deleted several times at once could slow the database down for everybody | Red team, with ten requests at once | On Cosmos DB, one emptying at a time in the whole app; others wait up to 15 seconds and are then asked to try again. PostgreSQL, which is live now, needs no such brake by design | `CosmosErasePaceTests`, for Cosmos DB |
| 13 | A delete address with its ID missing emptied the user's own Recently deleted | Red team, with odd addresses | Emptying needs a header that confirms it | `DeletedRecipeEndpointTests`, 10 cases |
| 14 | "Delete all" also erased a recipe that was deleted on another device and never seen in this list | Red team | The list is read again, and the question is asked again if there is more in it | `emptyReadsAgain.test.mjs` |
| 15 | A press in the moment in which the app linked recipes in the background was refused | Web builder, from a browser trace | The press waits, up to 10 seconds | `saveAndUpdateDemo.test.mjs` |
| 16 | A test of the keyboard focus failed in about 1 of 25 runs, on a busy computer | Web builder, by logging every change of focus | A window that nothing had opened no longer gives the focus "back" | `useDialogFocus.test.mjs`, without any timing |
| 17 | An old tab could put a recipe back in the demo that another device had taken out | Security engineer, reading the code | Each action reads the list again before it sends (`latestAction.ts`) | `demoActions.test.mjs` |
| 18 | The set-up script would have switched Recently deleted on again after an emergency stop | Security engineer, reading the script | The live value is kept | `test_provision_azure.ps1` |
| 19 | The set-up script had grown to 681 lines with several jobs | Rules reviewer | Split into four files | The rules review. Nothing measures it |
| 20 | Without its store, a service would have shown recipes that the owner had switched off | Rules reviewer | The store is required, so it cannot be left out | The compiler |

## What went wrong in the work itself

- **Too much at once.** Heavy test runs at the same time made tests fail. The database emulator also crashed, sometimes with
  nothing else running. Heavy runs now take turns.
- **One folder for all.** A half-saved file of one builder broke another one's build. Tests now run in a copy, and the
  whole is tested when everybody is done.
- **Wrong attacks.** Six failures in the red team's first run were faults of its own test code. It corrected them and ran
  them again before it reported.
- **A time limit that looked like a fault.** A reviewer saw a whole test file fail without a reason, and later found that
  its own time limit had most likely cut the run off.
- **Too many messages.** The owner got more updates than they could use. Now it is one point at a time, in plain words.

## What to take from it

- **Use two devices.** Findings 5, 6, 7, 14 and 17 are one mistake: acting on a list that is no longer true. Whatever
  deletes everything or publishes reads the list again first.
- **Attack the fix too.** The first sign-in fix let a second kind of bad token through.
- **Break the code to test the tests.** Many gaps in the tests were found in that way.
- **A test that fails now and then has a reason.** Log what happens, and do not just run it again.
- **Ask when the contract and a test disagree.** The test was right.
