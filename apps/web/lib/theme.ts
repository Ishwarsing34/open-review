'use client';

import { useSyncExternalStore } from 'react';
import { DARK_QUERY, STORAGE_KEY } from './theme-script';

export type Theme = 'light' | 'dark';

const CHANGE_EVENT = 'themechange';

function savedTheme(): Theme | null {
    try {
        const value = localStorage.getItem(STORAGE_KEY);
        return value === 'light' || value === 'dark' ? value : null;
    } catch {
        return null; // storage can be blocked
    }
}

function applyTheme(theme: Theme) {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function setTheme(theme: Theme) {
    try {
        localStorage.setItem(STORAGE_KEY, theme);
    } catch {
        // The choice still applies to this page view.
    }
    applyTheme(theme);
}

function subscribe(onChange: () => void) {
    const media = window.matchMedia(DARK_QUERY);
    // Follow the system until the user picks a theme, and follow picks made in other tabs.
    const sync = () => applyTheme(savedTheme() ?? (media.matches ? 'dark' : 'light'));
    const onStorage = (e: StorageEvent) => {
        if (e.key === STORAGE_KEY) sync();
    };
    window.addEventListener(CHANGE_EVENT, onChange);
    window.addEventListener('storage', onStorage);
    media.addEventListener('change', sync);
    return () => {
        window.removeEventListener(CHANGE_EVENT, onChange);
        window.removeEventListener('storage', onStorage);
        media.removeEventListener('change', sync);
    };
}

/** The active theme, or undefined on the server and during hydration, when it is not known yet. */
export function useTheme(): Theme | undefined {
    return useSyncExternalStore<Theme | undefined>(
        subscribe,
        () => (document.documentElement.classList.contains('dark') ? 'dark' : 'light'),
        () => undefined,
    );
}
