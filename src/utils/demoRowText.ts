// The words of the page "Manage demo" and of its question about notes and photo. What an action came to is
// said in demoActionText.ts.
import type { DemoRow } from './demoRows';
import { sentence, shortTitle } from './importMessage';

const recipesAre = (count: number) => (count === 1 ? '1 recipe is' : `${count} recipes are`);

export const inDemoText = (count: number): string => `${recipesAre(count)} in the demo.`;

/** While the service is older than this page, it does not say which recipes stand for the app's. */
export const NOT_KNOWN_YET = 'The app is being updated. Try again in a few minutes.';
export const notLoadedText = (problem: string): string => `This page could not be loaded. ${sentence(problem)}`;

/** The state of a recipe, under its title. */
export function stateText({ inDemo, isOwn, forNewAccounts, edit, oldVersionIn, lookAt }: DemoRow): string {
  if (!isOwn) return `${inDemo ? 'In' : 'Not in'} the demo. Comes with the app`;
  if (edit === 'look') {
    const what = [...(lookAt.notes ? ['notes'] : []), ...(lookAt.photo ? ['photo'] : [])].join(' and ');
    return `Edited. Look at the ${what} before ${lookAt.notes ? 'they go' : 'it goes'} in`;
  }
  if (edit === 'update') {
    return `Edited. ${oldVersionIn === 'demo' ? 'Demo shows' : 'New accounts get'} the old version`;
  }
  if (inDemo) return forNewAccounts ? 'In the demo. New accounts get it too' : 'In the demo';
  return forNewAccounts ? 'Not in the demo. New accounts get it' : 'Not in the demo';
}

/** The last line of the list, and its button. */
export const toCopyText = (count: number): string =>
  count === 1
    ? '1 recipe comes with the app. Copy it to change it.'
    : `${count} recipes come with the app. Copy them to change them.`;
export const copyAllText = (count: number): string => (count === 1 ? 'Copy 1' : `Copy all ${count}`);

/** The menu item that gives the recipe to new accounts, or stops that. */
export function newAccountsText({ isStarter, forNewAccounts }: Pick<DemoRow, 'isStarter' | 'forNewAccounts'>): string {
  if (isStarter) return `Give ${forNewAccounts ? "the app's" : 'my'} version to new accounts`;
  return forNewAccounts ? 'Stop giving to new accounts' : 'Give to new accounts';
}

/** What a notice says: a line in bold, and one under it. */
export interface NoticeText {
  heading: string;
  detail?: string;
}

/** `total` is 0 until it is known what there is to update. */
export const updatingText = (done: number, total: number, title: string): NoticeText => ({
  heading: 'Updating…',
  detail: total > 0 ? `${done + 1} of ${total}: ${title}` : undefined,
});

/** The first few, and how many more: the rows themselves can be behind "Show more" or left out by a search. */
function namesText(titles: readonly string[], shown: number): string {
  const names = titles.slice(0, shown).map(shortTitle).join(', ');
  const rest = titles.length - shown;
  return rest > 0 ? `${names} and ${rest} more` : names;
}
const NOTICE_NAMES = 3;

/** `titles`: of those that were not updated, as far as they are still on the page. */
export const partlyUpdatedText = (updated: number, failed: number, titles: readonly string[]): NoticeText => ({
  heading:
    updated === 0
      ? `${recipesAre(failed)} not updated.`
      : `${recipesAre(updated)} updated, ${failed} ${failed === 1 ? 'is' : 'are'} not.`,
  detail: titles.length > 0 ? `Not updated: ${namesText(titles, NOTICE_NAMES)}` : undefined,
});

export const notUpdatedAtAllText = (problem: string): NoticeText => ({
  heading: 'Nothing was updated.',
  detail: sentence(problem),
});

/** `isOnlyDemo`: all the old versions are in the demo, and none only with new accounts. */
export function editedText(count: number, isOnlyDemo: boolean): NoticeText {
  const heading = count === 1 ? 'You edited 1 recipe.' : `You edited ${count} recipes.`;
  const old = count === 1 ? 'old version' : 'old versions';
  if (isOnlyDemo) return { heading, detail: `The demo shows the ${old}.` };
  return { heading, detail: `The ${old} ${count === 1 ? 'is' : 'are'} still in use.` };
}

/** When every edited recipe has to be looked at first. */
export const onlyToLookAtText = (titles: readonly string[]): NoticeText => ({
  heading: `${titles.length === 1 ? '1 recipe has' : `${titles.length} recipes have`} new notes or a new photo.`,
  detail: `Look at: ${namesText(titles, NOTICE_NAMES)}`,
});

/** More than in the other notices: the owner answers for all of them at once. */
const SAME_NAMES_SHOWN = 5;

export function sameNamesText(titles: readonly string[]): NoticeText {
  const which =
    titles.length === 1
      ? '1 of your recipes has the same name as a recipe that comes with the app.'
      : `${titles.length} of your recipes have the same name as recipes that come with the app.`;
  return { heading: `${which} Use yours in the demo instead?`, detail: namesText(titles, SAME_NAMES_SHOWN) };
}

/** What the question is asked for. 'options' is from More, 'give' is for new accounts. */
export type IncludePurpose = 'put' | 'update' | 'options' | 'give';

/** The title of the question, and its main button. `place`: whose version is updated. */
export function includeText(
  purpose: IncludePurpose,
  place: DemoRow['oldVersionIn'],
  title: string
): { heading: string; send: string } {
  const name = `“${shortTitle(title)}”`;
  switch (purpose) {
    case 'put':
      return { heading: `Put ${name} in the demo?`, send: 'Put in the demo' };
    case 'update':
      if (place === 'newAccounts') return { heading: `Update ${name} for new accounts?`, send: 'Update' };
      return { heading: `Update ${name} in the demo?`, send: 'Update the demo' };
    case 'options':
      return { heading: `Notes and photo of ${name}`, send: 'Update the demo' };
    case 'give':
      return { heading: `Give ${name} to new accounts?`, send: 'Give to new accounts' };
  }
}
