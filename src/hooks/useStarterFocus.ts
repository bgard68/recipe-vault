import { useEffect, useRef } from 'react';

/**
 * Ignores the repeats of a key that is being held, until it is released or another one is pressed. The
 * key that closed the dialog would otherwise go on in what is underneath: Enter presses the button that
 * gets the focus, and Escape closes the next dialog.
 */
function ignoreHeldKey(): void {
  const onKeyDown = (e: KeyboardEvent) => {
    // A new press, so the held key was released, or no longer repeats.
    if (!e.repeat) {
      window.removeEventListener('keydown', onKeyDown, true);
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  window.addEventListener('keydown', onKeyDown, true);
}

/**
 * Gives the focus back to the button that started an action, for a dialog that opens while the action
 * runs. The browser drops the focus of a button that is disabled meanwhile, so useDialogFocus finds no
 * opener to return it to, and the button cannot take it until the action has ended.
 *
 * `open`: whether that dialog is open; presses in it start nothing. Call the returned function when it
 * is about to close: once it has, and the button can be pressed again, the button gets the focus.
 */
export function useStarterFocus(open: boolean): () => void {
  const starter = useRef<HTMLButtonElement | null>(null);
  const wanted = useRef(false);

  useEffect(() => {
    if (open) return undefined;
    // From the click, not the focus: Safari does not focus a button that is clicked.
    const onClick = (e: MouseEvent) => {
      const button = e.target instanceof Element ? e.target.closest('button') : null;
      if (button) starter.current = button;
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [open]);

  useEffect(() => {
    const button = starter.current;
    if (open || !wanted.current || !button) return undefined;
    wanted.current = false;
    const focusWhenEnabled = () => {
      if (button.disabled) return;
      observer.disconnect();
      // The user, or the dialog underneath, may have put the focus somewhere meanwhile.
      if (document.activeElement === document.body) button.focus();
    };
    const observer = new MutationObserver(focusWhenEnabled);
    observer.observe(button, { attributes: true, attributeFilter: ['disabled'] });
    focusWhenEnabled();
    return () => observer.disconnect();
  }, [open]);

  return () => {
    wanted.current = true;
    ignoreHeldKey();
  };
}
