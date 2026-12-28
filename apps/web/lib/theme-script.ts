// Kept apart from theme.ts: the root layout is a server component and cannot import a file with hooks.

export const STORAGE_KEY = 'theme';
export const DARK_QUERY = '(prefers-color-scheme: dark)';

/**
 * Runs inline in <head>, before the first paint, so a saved or system theme never flashes the wrong colours.
 * The `dark` class on <html> is the source of truth; everything else reads it.
 */
export const themeInitScript = `(function(){var t;try{t=localStorage.getItem('${STORAGE_KEY}')}catch(e){}
document.documentElement.classList.toggle('dark',t?t==='dark':matchMedia('${DARK_QUERY}').matches)})()`;
