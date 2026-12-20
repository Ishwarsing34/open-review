import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
    return twMerge(clsx(inputs));
}

export function formatMs(ms: number): string {
    if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`;
    return `${Math.round(ms)}ms`;
}

export function formatDate(isoString: string | null): string {
    if (!isoString) return '-';
    const date = new Date(isoString);
    return date.toLocaleString('en-GB', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
    });
}

/** "just now", "5m ago", "3h ago", "2d ago"; future dates read "in 5m". */
export function timeAgo(isoString: string | null | undefined, now: number = Date.now()): string {
    if (!isoString) return '-';
    const diff = new Date(isoString).getTime() - now;
    const abs = Math.abs(diff);
    const minutes = Math.floor(abs / 60_000);
    let label: string;
    if (minutes < 1) return diff > 0 ? 'in a moment' : 'just now';
    if (minutes < 60) label = `${minutes}m`;
    else if (minutes < 60 * 24) label = `${Math.floor(minutes / 60)}h`;
    else if (minutes < 60 * 24 * 30) label = `${Math.floor(minutes / (60 * 24))}d`;
    else label = new Date(isoString).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    if (minutes >= 60 * 24 * 30) return label;
    return diff > 0 ? `in ${label}` : `${label} ago`;
}
