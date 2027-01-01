// The words of the page "Manage demo" that count recipes: the line under its title, and the panel that says
// what is waiting. Each names only the places that a recipe is really in.
import type { Publication } from '../types/publicRecipe';

/** A heading and the line under it. */
export interface PanelText {
  heading: string;
  detail: string;
}

type Places = Pick<Publication, 'inDemo' | 'forNewAccounts'>;

const recipesText = (count: number) => `${count} recipe${count === 1 ? '' : 's'}`;
const versions = (count: number) => (count === 1 ? 'version' : 'versions');

/** Titles in a sentence. Of a long list only the first are named. */
function namesText(titles: readonly string[]): string {
  const named = titles.length > 4 ? [...titles.slice(0, 3), `${titles.length - 3} more`] : titles;
  return named.length < 2 ? named.join('') : `${named.slice(0, -1).join(', ')} and ${named[named.length - 1]}`;
}

export interface DemoCounts {
  /** Recipes that come with the app. The demo shows every one. */
  builtIn: number;
  /** Of those, how many a new account is given. */
  builtInForNewAccounts: number;
  /** The owner's public recipes; null while they are not known. */
  mine: readonly Places[] | null;
}

/** Under the title. Leaves out what is not known. */
export function demoCountsText({ builtIn, builtInForNewAccounts, mine }: DemoCounts): string {
  if (!mine) return `${recipesText(builtIn)} in the demo are built into the app.`;
  const shown = mine.filter(({ inDemo }) => inDemo).length;
  const given = builtInForNewAccounts + mine.filter(({ forNewAccounts }) => forNewAccounts).length;
  const whose = shown === 0 ? 'all built into the app' : `${shown} of yours and ${builtIn} built into the app`;
  return `The demo shows ${recipesText(shown + builtIn)}${shown === 0 ? ', ' : ': '}${whose}. New accounts start with ${given}.`;
}

/** Who still has the old version; `which` is added to it. */
function oldVersionText(waiting: readonly Places[], which = ''): string {
  const old = `the old ${versions(waiting.length)}${which}.`;
  if (waiting.every(({ inDemo }) => inDemo)) return `The demo still shows ${old}`;
  if (waiting.some(({ inDemo }) => inDemo)) return `The demo and new accounts still have ${old}`;
  return `New accounts still get ${old}`;
}

export const waitingText = (waiting: readonly Places[]): PanelText => ({
  heading: `You changed ${recipesText(waiting.length)}`,
  detail: oldVersionText(waiting),
});

/** Beside "Update the demo": what pressing it does with these. */
export function updateHint(toSend: readonly Places[]): string {
  const places = [
    ...(toSend.some(({ inDemo }) => inDemo) ? ['in the demo'] : []),
    ...(toSend.some(({ forNewAccounts }) => forNewAccounts) ? ['in new accounts'] : []),
  ];
  return `Puts your new ${versions(toSend.length)} ${places.join(' and ')}.`;
}

/** Why a recipe is not updated by the button. */
export function lookFirstText({ notesChanged, photoChanged }: Pick<Publication, 'notesChanged' | 'photoChanged'>): string {
  if (notesChanged && photoChanged) return 'Its notes and photo changed too. Look at them first.';
  if (notesChanged) return 'Its notes changed too. Look at them first.';
  if (photoChanged) return 'Its photo changed too. Look at it first.';
  return 'Look at it before you update it.';
}

export function partlyText(updated: number, failed: readonly Places[]): PanelText {
  const are = (count: number) => (count === 1 ? 'is' : 'are');
  const heading =
    updated === 0
      ? `${recipesText(failed.length)} ${are(failed.length)} not updated`
      : `${recipesText(updated)} ${are(updated)} updated, ${failed.length} ${are(failed.length)} not`;
  return { heading, detail: oldVersionText(failed, failed.length === 1 ? ' of this one' : ' of these') };
}

export function updatedText(updated: readonly (Places & { title: string })[]): PanelText {
  const shown = updated.filter(({ inDemo }) => inDemo).map(({ title }) => title);
  const onlyGiven = updated.filter(({ inDemo }) => !inDemo).map(({ title }) => title);
  const given = `New accounts now get your new ${namesText(onlyGiven)}.`;
  if (shown.length === 0) return { heading: 'New accounts are updated', detail: given };
  const detail = `It now shows your new ${namesText(shown)}.`;
  return { heading: 'The demo is updated', detail: onlyGiven.length > 0 ? `${detail} ${given}` : detail };
}

export const NOTHING_WAITING = 'The demo shows your latest recipes.';
