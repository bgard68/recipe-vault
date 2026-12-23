// What the browser's Back closes, one step at a time: the open windows, and under them the meal plan
// or the shopping list. Each open step has one history entry of its own, above the app's first one,
// so the number of steps and the place in the history go together:
//
//   a step opens                 -> a new entry is added
//   the app closes a step itself -> its entry is left again, so that no Back is spent on it
//   Back                         -> the top step closes; one that stays open gets its entry back
//   Forward, or a reload         -> an entry whose step is gone is left again
//
// An entry holds only its number, never what was open. The address stays the app's own.

/** The key in history.state. Everything read from there is checked: any page script can write it. */
const DEPTH_KEY = 'backSteps';

interface BackStep {
  /** Returns false when it stays open: it is busy, or the user wants to keep what they typed. */
  close: () => boolean;
}

/** The steps now open, oldest first. */
const steps: BackStep[] = [];

/** The history.go() that is under way: the browser changes entry only later, with a popstate. */
let travel: { to: number; address: string | null } | null = null;
let started = false;

/** How many steps the current entry stands for; null for an entry that this module did not mark. */
function markedDepth(): number | null {
  const state: unknown = window.history.state;
  if (typeof state !== 'object' || state === null) return null;
  const depth = (state as Record<string, unknown>)[DEPTH_KEY];
  return typeof depth === 'number' && Number.isInteger(depth) && depth >= 0 ? depth : null;
}

/** Without the part after #, which can be a shared link's token. */
const currentAddress = () => window.location.pathname + window.location.search;

function travelTo(to: number, from: number, address: string | null): void {
  // Set first, for a browser that changes entry at once.
  travel = { to, address };
  // Only while under way: with this listener, some browsers do not keep the page for Back.
  window.addEventListener('beforeunload', onBeforeUnload);
  window.history.go(to - from);
}

function endTravel(): void {
  travel = null;
  window.removeEventListener('beforeunload', onBeforeUnload);
}

/**
 * Another Back, out of the app, has taken the place of the history.go() under way, which then never
 * arrives. If the user is asked and stays, this goes on after the question and sends it again.
 */
function onBeforeUnload(): void {
  setTimeout(() => {
    const depth = markedDepth();
    if (travel && depth !== null && depth !== travel.to) window.history.go(travel.to - depth);
  });
}

/** Makes the place in the history match the open steps, after steps were opened or closed. */
function settle(): void {
  if (!started || travel) return;
  let depth = markedDepth();
  if (depth === null) {
    depth = 0;
    window.history.replaceState({ [DEPTH_KEY]: depth }, '');
  }
  if (depth > steps.length) {
    // Leaving the demo takes `demo` out of this entry's address only, and must not bring it back.
    travelTo(steps.length, depth, currentAddress());
    return;
  }
  while (depth < steps.length) {
    depth += 1;
    window.history.pushState({ [DEPTH_KEY]: depth }, '');
  }
}

function remove(step: BackStep): void {
  const index = steps.indexOf(step);
  if (index !== -1) steps.splice(index, 1);
}

function onPopState(): void {
  const arrived = markedDepth();
  const expected = travel;
  endTravel();
  // Not Back: the user changed the part after # in the address, which makes an unmarked entry. A
  // shared link pasted there is main.tsx's, which has yet to read it; the next step marks the entry.
  if (arrived === null) return;

  if (expected?.to === arrived) {
    if (expected.address !== null && expected.address !== currentAddress()) {
      window.history.replaceState(window.history.state, '', expected.address);
    }
    // Steps may have been opened or closed meanwhile.
    settle();
    return;
  }

  // More than one at a time when the browser went back several entries at once.
  while (steps.length > arrived) {
    const top = steps[steps.length - 1];
    if (!top.close()) break;
    remove(top);
  }
  // Up again for a step that stayed open, down for an entry whose step is gone (Forward). Never a
  // new entry here: browsers may skip one that was added without a tap or a key press.
  if (steps.length !== arrived) travelTo(steps.length, arrived, null);
}

/** Starts listening; also leaves the entry of a step that was open before a reload. */
export function startBackSteps(): () => void {
  started = true;
  window.addEventListener('popstate', onPopState);
  queueMicrotask(settle);
  return () => {
    started = false;
    endTravel();
    window.removeEventListener('popstate', onPopState);
  };
}

/** Adds a step on top of the open ones. Returns what removes it, for when it closed. */
export function addBackStep(close: () => boolean): () => void {
  const step: BackStep = { close };
  steps.push(step);
  // Later, so that one window replacing another in the same update changes no history at all.
  queueMicrotask(settle);
  return () => {
    remove(step);
    queueMicrotask(settle);
  };
}
