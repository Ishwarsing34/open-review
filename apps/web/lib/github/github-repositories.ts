'use client';

import { authClient } from '../auth-client';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5001';

export interface ConnectedRepository {
    id: string;
    name: string;
    owner: string;
    fullName: string;
    url: string;
    isPrivate: boolean;
    defaultBranch: string;
    createdAt: string;
    indexing: {
        branch: string;
        /** 'indexing' | 'indexed' | 'failed' | null (never indexed) */
        status: string | null;
        lastIndexedAt: string | null;
        commitSha: string | null;
        indexedFiles: number;
        failedFiles: number;
        /** job status: pending | processing | completed | failed */
        lastJob: {
            id: string;
            status: string;
            error: string | null;
            createdAt: string;
            nextRetryAt: string | null;
        } | null;
    } | null;
}

export async function fetchConnectedRepositories(): Promise<ConnectedRepository[]> {
    const { data: session } = await authClient.getSession();

    if (!session) {
        throw new Error('No session found');
    }

    const response = await fetch(`${API_BASE_URL}/api/github/connected`, {
        headers: {
            Authorization: `Bearer ${session.session?.token}`,
        },
        credentials: 'include',
    });

    if (!response.ok) {
        const error = await response.json();
        throw new Error(error.message || 'Failed to fetch connected repositories');
    }

    const result = await response.json();

    if (!result.success) {
        throw new Error(result.message || 'Failed to fetch connected repositories');
    }

    return result.content;
}

export async function reindexRepository(repoId: string): Promise<{ jobId: string; branch: string }> {
    const { data: session } = await authClient.getSession();

    if (!session) {
        throw new Error('No session found');
    }

    const response = await fetch(`${API_BASE_URL}/api/github/repos/${encodeURIComponent(repoId)}/reindex`, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${session.session?.token}`,
        },
        credentials: 'include',
    });
    const result = await response.json().catch(() => null);

    if (response.status === 409) {
        throw new Error(result?.message || 'Indexing is already queued or running for this repository');
    }
    if (!response.ok || result?.success === false) {
        throw new Error(result?.message || `Failed to start indexing (${response.status})`);
    }

    return result?.content ?? result;
}
