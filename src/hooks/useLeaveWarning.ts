import { useEffect } from 'react';

/** Has the browser ask before a reload, Back or closing the tab, while `unsaved` is true. */
export function useLeaveWarning(unsaved: boolean): void {
  // Only while something is unsaved: with this listener, some browsers do not keep the page for Back.
  useEffect(() => {
    if (!unsaved) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [unsaved]);
}
