import { useEffect, useState } from 'react';
import { isDomException } from '../utils/errors';

const THEME_KEY = 'recipe-vault.theme';

// The theme is a convenience. When the browser blocks storage (SecurityError, some private
// modes) or it is full (QuotaExceededError), the app must still start: the theme just isn't
// remembered. Before, the blocked read threw during the first render and left a blank page.
// Any other error is a bug and is rethrown.
function readSavedTheme(): string | null {
  try {
    return localStorage.getItem(THEME_KEY);
  } catch (err) {
    if (!isDomException(err, 'SecurityError')) throw err;
    return null;
  }
}

function saveTheme(theme: string): void {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch (err) {
    if (!isDomException(err, 'SecurityError', 'QuotaExceededError')) throw err;
  }
}

/** The light/dark theme, applied to <html data-theme> and remembered across visits. */
export function useTheme() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => (readSavedTheme() === 'dark' ? 'dark' : 'light'));

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    saveTheme(theme);
  }, [theme]);

  const toggleTheme = () => setTheme((t) => (t === 'light' ? 'dark' : 'light'));

  return { theme, toggleTheme };
}
