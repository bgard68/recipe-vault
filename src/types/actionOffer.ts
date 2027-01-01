/** A line of text; of the `name` in it, as much is shown as there is room for. */
export type BarText = string | { before: string; name: string; after: string };

/** What the bar at the bottom of the page says, and the one thing that can be done about it (ActionBar). */
export interface ActionOffer {
  text: BarText;
  /** On the button. */
  action: string;
  /** Instead of `text` while the action runs. */
  running: BarText;
  /** For a screen reader only, when the bar appears: that there is something to press. */
  hint?: string;
  /** How long it is on screen, in milliseconds. Null: until it is used or closed. */
  lasts: number | null;
  /** The text says what went wrong, so it may take more lines, and is read out at once. */
  failed?: boolean;
  /** The toast that says the same as this bar, and so is only read out while the bar is there. */
  replaces?: string;
  /** Gives what the bar says next, or null when it is no longer needed. Never rejects. */
  run: () => Promise<ActionOffer | null>;
}

export const plainText = (text: BarText): string =>
  typeof text === 'string' ? text : `${text.before}${text.name}${text.after}`;
