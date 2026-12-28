// Kept apart from theme.ts: the root layout is a server component and cannot import a file with hooks.

export const STORAGE_KEY = 'theme';

/**
 * Runs inline in <head>, before the first paint, so a saved dark theme never flashes light.
 * Light is the default, whatever the system setting is.
 * The `dark` class on <html> is the source of truth; everything else reads it.
 */
export const themeInitScript = `(function(){var t;try{t=localStorage.getItem('${STORAGE_KEY}')}catch(e){}
document.documentElement.classList.toggle('dark',t==='dark')})()`;
