'use client';

import { ChevronRight, Rocket } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
    Sidebar as ShadcnSidebar,
    SidebarContent,
    SidebarFooter,
    SidebarHeader,
    SidebarMenu,
    SidebarMenuButton,
    SidebarMenuItem,
    useSidebar,
} from '@/components/ui/sidebar';
import { useSessionUser } from '@/lib/use-session-user';
import { cn } from '@/lib/utils';
import { navItems } from './nav-items';

export function Sidebar() {
    const pathname = usePathname();
    const { state } = useSidebar();
    const user = useSessionUser();

    return (
        <ShadcnSidebar collapsible="icon">
            <SidebarHeader
                className={cn('h-13 justify-center border-b border-sidebar-border px-3', {
                    'px-2': state !== 'expanded',
                })}
            >
                <div className="flex items-center gap-2 overflow-hidden">
                    <div className="flex size-7 shrink-0 items-center justify-center rounded-md bg-orange-500 text-[13px] font-bold text-black">
                        RP
                    </div>

                    {state === 'expanded' && (
                        <span className="flex-1 truncate text-sm font-semibold text-sidebar-foreground group-data-[collapsible=icon]:hidden">
                            {user?.name}
                        </span>
                    )}
                </div>
            </SidebarHeader>

            <SidebarContent className="px-1 py-2">
                <SidebarMenu>
                    {navItems.map(({ icon: Icon, label, route }) => {
                        const active = pathname.includes(route);
                        return (
                            <SidebarMenuItem key={label}>
                                <SidebarMenuButton
                                    render={<Link href={`/${route}`} />}
                                    isActive={active}
                                    tooltip={label}
                                    className={cn(
                                        'mb-0.5 rounded-md transition-all',
                                        active ? 'font-medium [&_svg]:text-brand' : 'text-muted-foreground',
                                    )}
                                >
                                    <Icon size={15} style={{ flexShrink: 0 }} />
                                    <span>{label}</span>
                                </SidebarMenuButton>
                            </SidebarMenuItem>
                        );
                    })}
                </SidebarMenu>
            </SidebarContent>

            {state === 'expanded' && (
                <SidebarFooter className="px-3 pb-3">
                    <div className="rounded-lg border border-sidebar-border bg-card p-3 group-data-[collapsible=icon]:hidden">
                        <div className="flex items-start gap-2">
                            <Rocket size={14} className="mt-px shrink-0 text-brand" />
                            <div>
                                <p className="text-xs mb-1 line-clamp-1 text-foreground">
                                    Get started with <span className="font-semibold text-brand">AI Review</span>
                                </p>
                                <p className="text-xs line-clamp-2 text-muted-foreground">
                                    <span className="text-foreground/80">Up Next:</span> Checkout your first AI review
                                </p>
                            </div>
                            <ChevronRight size={13} className="mt-px shrink-0 text-muted-foreground" />
                        </div>
                    </div>
                </SidebarFooter>
            )}
        </ShadcnSidebar>
    );
}
