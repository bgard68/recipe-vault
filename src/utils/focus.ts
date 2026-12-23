/** True when the control that had the focus is gone or disabled, so a keyboard user has lost their place. */
export function isFocusLost(): boolean {
  const active = document.activeElement;
  return !active || active === document.body || (active instanceof HTMLButtonElement && active.disabled);
}
