'use client';

import { useQuery } from '@tanstack/react-query';
import {
    ArrowUpDown,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    ChevronsLeft,
    ChevronsRight,
    ExternalLink,
    Search,
} from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { fetchConnectedRepositories } from '@/lib/github/github-repositories';
import { AddRepositoriesButton } from './add-repositories-button';

export function DashboardContent() {
    const [rowsPerPage, setRowsPerPage] = useState(10);
    const [search, setSearch] = useState('');

    const { data: connectedRepos, isLoading } = useQuery({
        queryKey: ['connected-repositories'],
        queryFn: fetchConnectedRepositories,
    });

    const repos = useMemo(() => {
        const list = (connectedRepos ?? []) as unknown as { name: string; fullName: string; url?: string }[];
        const q = search.trim().toLowerCase();
        return q ? list.filter((r) => r.fullName.toLowerCase().includes(q)) : list;
    }, [connectedRepos, search]);

    return (
        <main className="flex-1 overflow-y-auto px-8 py-6" style={{ background: '#fafafa' }}>
            <h1 className="text-2xl font-bold mb-1" style={{ color: '#18181b' }}>
                Repositories
            </h1>
            <p className="text-sm mb-5" style={{ color: '#71717a' }}>
                List of repositories accessible to ReviewPilot.
            </p>

            <div className="flex items-center justify-between mb-4">
                <div
                    className="flex items-center gap-2 rounded-lg px-3"
                    style={{
                        background: '#ffffff',
                        border: '1px solid #e4e4e7',
                        height: 38,
                        maxWidth: 320,
                    }}
                >
                    <Search size={14} color="#a1a1aa" />
                    <input
                        placeholder="Search repositories"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        className="flex-1 bg-transparent text-sm outline-none"
                        style={{ color: '#18181b', caretColor: '#18181b' }}
                    />
                </div>
                <AddRepositoriesButton />
            </div>

            <div className="rounded-xl overflow-hidden" style={{ border: '1px solid #e4e4e7' }}>
                <div
                    className="flex items-center px-4 py-2.5"
                    style={{
                        background: '#f4f4f5',
                        borderBottom: '1px solid #e4e4e7',
                    }}
                >
                    <button
                        className="flex items-center gap-1.5 text-xs font-medium"
                        style={{
                            background: 'transparent',
                            border: 'none',
                            cursor: 'pointer',
                            color: '#71717a',
                        }}
                        type="button"
                    >
                        Repository
                        <ArrowUpDown size={12} color="#a1a1aa" />
                    </button>
                </div>

                {isLoading ? (
                    <div className="flex items-center justify-center py-12">
                        <div className="w-5 h-5 border-2 border-neutral-200 border-t-blue-400 rounded-full animate-spin" />
                    </div>
                ) : repos.length > 0 ? (
                    repos.map((r) => (
                        <div
                            key={r.fullName}
                            className="flex items-center justify-between transition-colors bg-white hover:bg-[#fafafa]"
                            style={{ borderBottom: '1px solid #f4f4f5' }}
                        >
                            <Link
                                href={`/review-history?repo=${encodeURIComponent(r.name)}`}
                                title="View reviews for this repository"
                                className="flex-1 px-4 py-3.5 text-sm font-medium hover:underline"
                                style={{ color: '#2563eb' }}
                            >
                                {r.fullName}
                            </Link>
                            <a
                                href={r.url ?? `https://github.com/${r.fullName}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="flex items-center gap-1 px-4 py-3.5 text-xs hover:underline"
                                style={{ color: '#71717a' }}
                            >
                                GitHub <ExternalLink size={12} />
                            </a>
                        </div>
                    ))
                ) : (
                    <div className="flex items-center justify-center py-12 bg-white" style={{ color: '#a1a1aa' }}>
                        <span>{search ? 'No repositories match your search' : 'No connected repositories'}</span>
                    </div>
                )}
            </div>

            <div className="flex items-center justify-end gap-3 mt-3" style={{ color: '#71717a', fontSize: 13 }}>
                <div className="flex items-center gap-2">
                    <span>Rows per page</span>
                    <div
                        className="flex items-center gap-1 rounded px-2 py-1"
                        style={{
                            background: '#ffffff',
                            border: '1px solid #e4e4e7',
                            cursor: 'pointer',
                        }}
                    >
                        <span style={{ color: '#18181b' }}>{rowsPerPage}</span>
                        <ChevronDown size={12} color="#a1a1aa" />
                    </div>
                </div>
                <span style={{ color: '#71717a' }}>Page 1 of 1</span>
                <div className="flex items-center gap-0.5">
                    {[ChevronsLeft, ChevronLeft, ChevronRight, ChevronsRight].map((Icon, i) => (
                        <button
                            key={i}
                            type="button"
                            className="flex items-center justify-center rounded"
                            style={{
                                width: 26,
                                height: 26,
                                background: 'transparent',
                                border: 'none',
                                cursor: 'pointer',
                                color: '#a1a1aa',
                            }}
                        >
                            <Icon size={14} />
                        </button>
                    ))}
                </div>
            </div>
        </main>
    );
}
