'use client';

import { Bell, Bookmark, ChevronDown, GitBranch, HelpCircle, LogOut, PanelLeft, Search } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import { useState } from 'react';
import { useSidebar } from '@/components/ui/sidebar';
import { authClient } from '@/lib/auth-client';
import { useSessionUser } from '@/lib/use-session-user';
import { cn } from '@/lib/utils';
import { navItemFor } from './nav-items';
import { ThemeToggle } from './theme-toggle';

export function Navbar() {
    const { toggleSidebar } = useSidebar();
    const [dropdownOpen, setDropdownOpen] = useState(false);
    const router = useRouter();
    const user = useSessionUser();
    const page = navItemFor(usePathname());
    const PageIcon = page?.icon ?? GitBranch;
    return (
        <header className="flex items-center justify-between h-13 shrink-0 border-b border-border bg-card px-4">
            <div className="flex items-center gap-3">
                <button
                    onClick={(e) => {
                        e.stopPropagation();
                        toggleSidebar();
                    }}
                    type="button"
                    aria-label="Toggle sidebar"
                    className="flex items-center justify-center rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                >
                    <PanelLeft size={16} />
                </button>
                <div className="flex size-5.5 items-center justify-center rounded border border-border bg-muted">
                    <PageIcon size={12} className="text-muted-foreground" />
                </div>
                <span className="text-sm font-medium text-foreground">{page?.label ?? 'ReviewPilot'}</span>
            </div>

            <div className="flex items-center gap-1 relative">
                {[Search, Bell, HelpCircle, Bookmark].map((Icon, i) => (
                    <button
                        key={i}
                        type="button"
                        className="flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                    >
                        <Icon size={16} />
                    </button>
                ))}
                <ThemeToggle />

                <button
                    className={cn(
                        'ml-1 flex items-center gap-1.5 rounded-md px-1.5 py-1 transition-colors hover:bg-muted',
                        dropdownOpen && 'bg-muted',
                    )}
                    type="button"
                    aria-label="Account menu"
                    onClick={(e) => {
                        e.stopPropagation();
                        setDropdownOpen(!dropdownOpen);
                    }}
                >
                    {user?.image ? (
                        <img
                            src={user.image}
                            alt={user.name || 'User'}
                            className="rounded-full"
                            style={{
                                width: 26,
                                height: 26,
                                flexShrink: 0,
                            }}
                        />
                    ) : (
                        <div
                            className="rounded-full flex items-center justify-center text-xs font-bold"
                            style={{
                                width: 26,
                                height: 26,
                                background: 'linear-gradient(135deg, #f97316, #9a3412)',
                                color: '#fff',
                                flexShrink: 0,
                            }}
                        >
                            {user?.name?.[0]?.toUpperCase() || 'U'}
                        </div>
                    )}
                    <ChevronDown size={13} className="text-muted-foreground" />
                </button>

                {dropdownOpen && (
                    <div
                        className="absolute top-10 right-0 z-50 w-60 overflow-hidden rounded-xl border border-border bg-popover shadow-xl"
                        role="button"
                        tabIndex={0}
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                                e.stopPropagation();
                            }
                        }}
                    >
                        <div className="flex items-center gap-3 border-b border-border px-4 py-3">
                            {user?.image ? (
                                <img
                                    src={user.image}
                                    alt={user.name || 'User'}
                                    className="rounded-full shrink-0"
                                    style={{
                                        width: 36,
                                        height: 36,
                                    }}
                                />
                            ) : (
                                <div
                                    className="rounded-full flex items-center justify-center text-sm font-bold shrink-0"
                                    style={{
                                        width: 36,
                                        height: 36,
                                        background: 'linear-gradient(135deg, #f97316, #9a3412)',
                                        color: '#fff',
                                    }}
                                >
                                    {user?.name?.[0]?.toUpperCase() || 'U'}
                                </div>
                            )}
                            <div>
                                <p className="text-sm font-semibold text-foreground">{user?.name || 'User'}</p>
                                <p className="text-xs text-muted-foreground">{user?.email || ''}</p>
                            </div>
                        </div>

                        <button
                            className="flex items-center gap-2.5 w-full px-4 py-3 text-left text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                            type="button"
                            onClick={() => {
                                authClient.signOut();
                                router.push('/');
                                setDropdownOpen(false);
                            }}
                        >
                            <LogOut size={14} />
                            Logout
                        </button>
                    </div>
                )}
            </div>
        </header>
    );
}
