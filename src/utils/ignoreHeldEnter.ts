/** The parts of a keydown event this needs; React's and the browser's both have them. */
interface KeyPress {
  key: string;
  repeat: boolean;
  preventDefault: () => void;
}

/**
 * For a button that hands the focus to another one when pressed: a held Enter key would go on to
 * press that one too, and so carry a row all the way back, or remove row after row.
 */
export function ignoreHeldEnter(e: KeyPress): void {
  if (e.key === 'Enter' && e.repeat) e.preventDefault();
}
