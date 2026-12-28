'use client';

import { Moon, Sun } from 'lucide-react';
import { setTheme, useTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';

export function ThemeToggle({ className }: { className?: string }) {
    const theme = useTheme();
    const label = theme ? `Switch to ${theme === 'dark' ? 'light' : 'dark'} mode` : 'Switch theme';
    return (
        <button
            type="button"
            aria-label={label}
            title={label}
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            className={cn(
                'flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground',
                className,
            )}
        >
            {/* CSS picks the icon, so the server-rendered markup is right in both themes. */}
            <Sun size={16} className="hidden dark:block" />
            <Moon size={16} className="dark:hidden" />
        </button>
    );
}
