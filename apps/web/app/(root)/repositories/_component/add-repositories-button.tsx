'use client';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, Plus, Settings2 } from 'lucide-react';
import { Button } from '@/components/ui/button';

// GitHub sends this URL to the existing installation's settings page when the app is already installed.
const GITHUB_APP_INSTALL_URL = `https://github.com/apps/${process.env.NEXT_PUBLIC_GITHUB_APP_SLUG}/installations/new`;

async function fetchInstallationStatus(): Promise<{ installed: boolean }> {
    const res = await fetch('/api/github/installation', { credentials: 'include' });
    if (!res.ok) return { installed: false };
    return res.json();
}

export function AddRepositoriesButton() {
    const { data, isLoading } = useQuery({
        queryKey: ['github-installation'],
        queryFn: fetchInstallationStatus,
    });

    const installed = data?.installed ?? false;
    const open = () => window.open(GITHUB_APP_INSTALL_URL, '_blank', 'noopener');

    if (isLoading) {
        return <Button disabled>Checking GitHub App…</Button>;
    }

    if (installed) {
        return (
            <Button
                variant="outline"
                onClick={open}
                title="Opens your GitHub App installation settings, where you choose which repositories ReviewPilot can access"
            >
                <Settings2 size={16} />
                Manage repositories on GitHub
                <ExternalLink size={14} />
            </Button>
        );
    }

    return (
        <Button onClick={open} title="Install the ReviewPilot GitHub App on your repositories">
            <Plus size={16} />
            Install GitHub App
        </Button>
    );
}
