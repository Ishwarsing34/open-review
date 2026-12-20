'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
    ArrowDown,
    ArrowUp,
    ArrowUpDown,
    ChevronLeft,
    ChevronRight,
    ChevronsLeft,
    ChevronsRight,
    ExternalLink,
    Loader2,
    RefreshCw,
    Search,
} from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import {
    type ConnectedRepository,
    fetchConnectedRepositories,
    reindexRepository,
} from '@/lib/github/github-repositories';
import { timeAgo } from '@/lib/utils';
import { AddRepositoriesButton } from './add-repositories-button';

type SortKey = 'name' | 'lastIndexed';
type SortDir = 'asc' | 'desc';

const PAGE_SIZES = [10, 25, 50];

/** True while an index job is queued or running for the repo. */
function isBusy(repo: ConnectedRepository) {
    const idx = repo.indexing;
    if (!idx) return false;
    const job = idx.lastJob?.status;
    return idx.status === 'indexing' || job === 'processing' || job === 'pending';
}

function IndexingChip({ repo, now }: { repo: ConnectedRepository; now: number }) {
    const idx = repo.indexing;
    let label: string;
    let tone: 'green' | 'amber' | 'red' | 'grey';
    let pulse = false;
    let title: string | undefined;

    const job = idx?.lastJob;
    if (!idx || (idx.status === null && !job)) {
        label = 'Not indexed';
        tone = 'grey';
    } else if (idx.status === 'indexing' || job?.status === 'processing') {
        label = 'Indexing…';
        tone = 'amber';
        pulse = true;
    } else if (job?.status === 'pending') {
        const retryAt = job.nextRetryAt ? new Date(job.nextRetryAt).getTime() : 0;
        if (retryAt > now) {
            label = `Waiting for API quota · resumes ${timeAgo(job.nextRetryAt, now)}`;
            tone = 'amber';
        } else {
            label = 'Queued';
            tone = 'amber';
        }
        pulse = true;
    } else if (idx.status === 'failed') {
        label = 'Failed';
        tone = 'red';
        title = job?.error ?? undefined;
    } else if (idx.status === 'indexed') {
        label = `Indexed · ${idx.indexedFiles} files · ${timeAgo(idx.lastIndexedAt, now)}`;
        tone = 'green';
    } else {
        label = 'Not indexed';
        tone = 'grey';
    }

    const tones = {
        green: 'bg-green-50 text-green-700 border-green-200',
        amber: 'bg-amber-50 text-amber-700 border-amber-200',
        red: 'bg-red-50 text-red-700 border-red-200',
        grey: 'bg-neutral-100 text-neutral-500 border-neutral-200',
    };
    const dots = { green: 'bg-green-500', amber: 'bg-amber-500', red: 'bg-red-500', grey: 'bg-neutral-400' };

    return (
        <span
            title={title}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs whitespace-nowrap ${tones[tone]}`}
        >
            <span className={`w-1.5 h-1.5 rounded-full ${dots[tone]} ${pulse ? 'animate-pulse' : ''}`} />
            {label}
            {idx && idx.failedFiles > 0 && <span> · {idx.failedFiles} failed files</span>}
        </span>
    );
}

function ReindexButton({ repo }: { repo: ConnectedRepository }) {
    const queryClient = useQueryClient();
    const mutation = useMutation({
        mutationFn: () => reindexRepository(repo.id),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: ['connected-repositories'] }),
    });
    const disabled = mutation.isPending || isBusy(repo);

    return (
        <div className="flex flex-col items-end gap-0.5">
            <button
                type="button"
                disabled={disabled}
                onClick={() => mutation.mutate()}
                className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors hover:bg-neutral-100 disabled:opacity-50 disabled:cursor-not-allowed"
                style={{ border: '1px solid #e4e4e7', background: '#ffffff', color: '#18181b', cursor: 'pointer' }}
            >
                {mutation.isPending ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                Re-index
            </button>
            {mutation.isError && <span className="text-[11px] text-red-600">{mutation.error.message}</span>}
        </div>
    );
}

export function DashboardContent() {
    const [rowsPerPage, setRowsPerPage] = useState(10);
    const [search, setSearch] = useState('');
    const [sortKey, setSortKey] = useState<SortKey>('name');
    const [sortDir, setSortDir] = useState<SortDir>('asc');
    const [page, setPage] = useState(1);

    const {
        data: connectedRepos,
        isLoading,
        dataUpdatedAt,
    } = useQuery({
        queryKey: ['connected-repositories'],
        queryFn: fetchConnectedRepositories,
        refetchInterval: (query) => (query.state.data?.some(isBusy) ? 10_000 : false),
    });

    const repos = useMemo(() => {
        const list = connectedRepos ?? [];
        const q = search.trim().toLowerCase();
        const filtered = q ? list.filter((r) => r.fullName.toLowerCase().includes(q)) : [...list];
        const dir = sortDir === 'asc' ? 1 : -1;
        filtered.sort((a, b) => {
            if (sortKey === 'name') return a.fullName.localeCompare(b.fullName) * dir;
            const at = a.indexing?.lastIndexedAt ? new Date(a.indexing.lastIndexedAt).getTime() : null;
            const bt = b.indexing?.lastIndexedAt ? new Date(b.indexing.lastIndexedAt).getTime() : null;
            if (at === null && bt === null) return a.fullName.localeCompare(b.fullName);
            if (at === null) return 1; // nulls last, whatever the direction
            if (bt === null) return -1;
            return (at - bt) * dir;
        });
        return filtered;
    }, [connectedRepos, search, sortKey, sortDir]);

    const totalPages = Math.max(1, Math.ceil(repos.length / rowsPerPage));
    const currentPage = Math.min(page, totalPages);
    const pageRepos = repos.slice((currentPage - 1) * rowsPerPage, currentPage * rowsPerPage);

    const toggleSort = (key: SortKey) => {
        setPage(1);
        if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
        else {
            setSortKey(key);
            setSortDir(key === 'name' ? 'asc' : 'desc');
        }
    };

    const sortIcon = (k: SortKey) =>
        sortKey !== k ? (
            <ArrowUpDown size={12} color="#a1a1aa" />
        ) : sortDir === 'asc' ? (
            <ArrowUp size={12} color="#52525b" />
        ) : (
            <ArrowDown size={12} color="#52525b" />
        );

    const headerButtonStyle = { background: 'transparent', border: 'none', cursor: 'pointer', color: '#71717a' };
    const pagerButtons = [
        { Icon: ChevronsLeft, label: 'First page', target: 1, disabled: currentPage <= 1 },
        { Icon: ChevronLeft, label: 'Previous page', target: currentPage - 1, disabled: currentPage <= 1 },
        { Icon: ChevronRight, label: 'Next page', target: currentPage + 1, disabled: currentPage >= totalPages },
        { Icon: ChevronsRight, label: 'Last page', target: totalPages, disabled: currentPage >= totalPages },
    ];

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
                        onChange={(e) => {
                            setSearch(e.target.value);
                            setPage(1);
                        }}
                        className="flex-1 bg-transparent text-sm outline-none"
                        style={{ color: '#18181b', caretColor: '#18181b' }}
                    />
                </div>
                <AddRepositoriesButton />
            </div>

            <div className="rounded-xl overflow-hidden" style={{ border: '1px solid #e4e4e7' }}>
                <div
                    className="flex items-center justify-between gap-6 px-4 py-2.5"
                    style={{
                        background: '#f4f4f5',
                        borderBottom: '1px solid #e4e4e7',
                    }}
                >
                    <button
                        className="flex items-center gap-1.5 text-xs font-medium"
                        style={headerButtonStyle}
                        type="button"
                        onClick={() => toggleSort('name')}
                    >
                        Repository
                        {sortIcon('name')}
                    </button>
                    <button
                        className="flex items-center gap-1.5 text-xs font-medium"
                        style={headerButtonStyle}
                        type="button"
                        onClick={() => toggleSort('lastIndexed')}
                    >
                        Last indexed
                        {sortIcon('lastIndexed')}
                    </button>
                </div>

                {isLoading ? (
                    <div className="flex items-center justify-center py-12">
                        <div className="w-5 h-5 border-2 border-neutral-200 border-t-blue-400 rounded-full animate-spin" />
                    </div>
                ) : pageRepos.length > 0 ? (
                    pageRepos.map((r) => (
                        <div
                            key={r.id}
                            className="flex items-center justify-between gap-4 px-4 py-3 transition-colors bg-white hover:bg-[#fafafa]"
                            style={{ borderBottom: '1px solid #f4f4f5' }}
                        >
                            <div className="flex flex-1 min-w-0 flex-col gap-1.5">
                                <Link
                                    href={`/review-history?repo=${encodeURIComponent(r.name)}`}
                                    title="View reviews for this repository"
                                    className="text-sm font-medium hover:underline truncate"
                                    style={{ color: '#2563eb' }}
                                >
                                    {r.fullName}
                                </Link>
                                <div>
                                    <IndexingChip repo={r} now={dataUpdatedAt} />
                                </div>
                            </div>
                            <ReindexButton repo={r} />
                            <a
                                href={r.url ?? `https://github.com/${r.fullName}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="flex items-center gap-1 text-xs hover:underline"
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
                    <label htmlFor="rows-per-page">Rows per page</label>
                    <select
                        id="rows-per-page"
                        value={rowsPerPage}
                        onChange={(e) => {
                            setRowsPerPage(Number(e.target.value));
                            setPage(1);
                        }}
                        className="rounded px-2 py-1 outline-none"
                        style={{
                            background: '#ffffff',
                            border: '1px solid #e4e4e7',
                            color: '#18181b',
                            cursor: 'pointer',
                        }}
                    >
                        {PAGE_SIZES.map((n) => (
                            <option key={n} value={n}>
                                {n}
                            </option>
                        ))}
                    </select>
                </div>
                <span style={{ color: '#71717a' }}>
                    Page {currentPage} of {totalPages}
                </span>
                <div className="flex items-center gap-0.5">
                    {pagerButtons.map(({ Icon, label, target, disabled }) => (
                        <button
                            key={label}
                            type="button"
                            aria-label={label}
                            disabled={disabled}
                            onClick={() => setPage(target)}
                            className="flex items-center justify-center rounded disabled:opacity-40 disabled:cursor-not-allowed"
                            style={{
                                width: 26,
                                height: 26,
                                background: 'transparent',
                                border: 'none',
                                cursor: disabled ? 'not-allowed' : 'pointer',
                                color: '#71717a',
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
