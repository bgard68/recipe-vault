import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { plainText, type ActionOffer } from '../types/actionOffer';

/** An offer on screen. A new object each time, so that the same offer made again is a new one. */
interface Shown {
  offer: ActionOffer;
  /** Milliseconds it still has; counted down only while nothing holds it. */
  left: number;
  running: boolean;
}

interface UseActionBarOptions {
  /** The toast on screen. It is in the bar's place, so the bar waits for it. */
  toast: string | null;
  notify: (message: string) => void;
  /** Gets the focus when the bar goes while the focus is in it. */
  returnFocusTo: RefObject<HTMLElement | null>;
}

const NOT_HELD = { pointer: false, focus: false };

function subscribeToPage(listener: () => void): () => void {
  document.addEventListener('visibilitychange', listener);
  return () => document.removeEventListener('visibilitychange', listener);
}

/** The bar at the bottom of the page with one thing to do, for as long as it can be done: see ActionBar. */
export function useActionBar({ toast, notify, returnFocusTo }: UseActionBarOptions) {
  const [shown, setShown] = useState<Shown | null>(null);
  const [running, setRunning] = useState(false);
  const [held, setHeld] = useState(NOT_HELD);
  const pageHidden = useSyncExternalStore(subscribeToPage, () => document.hidden);
  const barRef = useRef<HTMLDivElement>(null);
  /** As `shown`, but at once: an action can end long after the render that it was started in. */
  const current = useRef<Shown | null>(null);
  /** Counts what ended everything before it: an action from before then has nobody to tell. */
  const era = useRef(0);
  /** The toast that said the same as a bar that has gone: it can outlast the bar, and is not to show then. */
  const [outdatedToast, setOutdatedToast] = useState<string | null>(null);
  // Only that one: once it has gone, the same text is a new toast.
  if (outdatedToast !== null && toast !== outdatedToast) setOutdatedToast(null);

  const put = (next: Shown | null) => {
    current.current = next;
    setShown(next);
    setRunning(false);
  };

  const show = (offer: ActionOffer) => put({ offer, left: offer.lasts ?? 0, running: false });

  const remove = (outdated: string | null) => {
    if (barRef.current?.contains(document.activeElement)) returnFocusTo.current?.focus({ preventScroll: true });
    // An element that is removed tells nobody that the pointer has left it.
    setHeld(NOT_HELD);
    setOutdatedToast(outdated);
    put(null);
  };

  /** Takes the bar away. What its action still comes to is then nobody's to see. */
  const clear = () => {
    era.current += 1;
    remove(current.current?.offer.replaces ?? null);
  };

  /** Something newer has happened, and a toast says so. What the action still comes to has to be told. */
  const withdraw = () => remove(null);

  const sameAsToast = toast !== null && toast === (shown ? shown.offer.replaces : outdatedToast);
  const covered = toast !== null && !sameAsToast;
  const waits = covered || pageHidden || running || held.pointer || held.focus;

  useEffect(() => {
    if (!shown || shown.offer.lasts === null || waits) return;
    const since = performance.now();
    const timer = window.setTimeout(clear, shown.left);
    return () => {
      window.clearTimeout(timer);
      shown.left = Math.max(0, shown.left - (performance.now() - since));
    };
  }, [shown, waits]);

  const press = async () => {
    const mine = current.current;
    // At once, not only from the next render on: a double click is one action.
    if (!mine || mine.running) return;
    const startedIn = era.current;
    mine.running = true;
    setRunning(true);
    const next = await mine.offer.run();
    if (current.current === mine) {
      if (next) show(next);
      else clear();
    } else if (startedIn === era.current && next) {
      // Something newer has happened by now, but what went wrong has to be told.
      notify(plainText(next.text));
    }
  };

  return {
    offer: shown?.offer ?? null,
    running,
    /** A toast is in its place. */
    covered,
    /** The toast on screen is only to be read out: the bar says the same. */
    hidesToast: sameAsToast,
    barRef,
    show,
    clear,
    withdraw,
    press: () => void press(),
    /** The button is there only without a time limit. */
    close: () => {
      if (!current.current?.running) clear();
    },
    holdPointer: (pointer: boolean) => setHeld((now) => ({ ...now, pointer })),
    holdFocus: (focus: boolean) => setHeld((now) => ({ ...now, focus })),
  };
}

export type ActionBarState = ReturnType<typeof useActionBar>;
