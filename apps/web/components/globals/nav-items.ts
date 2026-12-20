import { GitBranch, LayoutDashboard, type LucideIcon, Settings, UserCog } from 'lucide-react';

export interface NavItem {
    icon: LucideIcon;
    label: string;
    route: string;
}

export const navItems: NavItem[] = [
    { icon: GitBranch, label: 'Repositories', route: 'repositories' },
    { icon: LayoutDashboard, label: 'Dashboard', route: 'dashboard' },
    { icon: Settings, label: 'Review history', route: 'review-history' },
    { icon: UserCog, label: 'Account Settings', route: 'settings' },
];

/** The nav item for a pathname such as `/review-history/abc`, matched on its first segment. */
export function navItemFor(pathname: string): NavItem | undefined {
    const segment = pathname.split('/').filter(Boolean)[0];
    return navItems.find((item) => item.route === segment);
}
