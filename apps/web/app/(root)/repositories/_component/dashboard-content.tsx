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
        green: 'bg-green-50 dark:bg-green-500/10 text-green-700 dark:text-green-400 border-green-200 dark:border-green-500/25',
        amber: 'bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-200 dark:border-amber-500/25',
        red: 'bg-red-50 dark:bg-red-500/10 text-red-700 dark:text-red-400 border-red-200 dark:border-red-500/25',
        grey: 'bg-muted text-muted-foreground border-border',
    };
    const dots = { green: 'bg-green-500', amber: 'bg-amber-500', red: 'bg-red-500', grey: 'bg-muted-foreground/60' };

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
                className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs border border-border bg-card text-foreground transition-colors hover:bg-muted disabled:opacity-50 disabled:cursor-not-allowed"
            >
                {mutation.isPending ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                Re-index
            </button>
            {mutation.isError && (
                <span className="text-[11px] text-red-600 dark:text-red-400">{mutation.error.message}</span>
            )}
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
            <ArrowUpDown size={12} className="text-muted-foreground" />
        ) : sortDir === 'asc' ? (
            <ArrowUp size={12} className="text-foreground" />
        ) : (
            <ArrowDown size={12} className="text-foreground" />
        );

    const pagerButtons = [
        { Icon: ChevronsLeft, label: 'First page', target: 1, disabled: currentPage <= 1 },
        { Icon: ChevronLeft, label: 'Previous page', target: currentPage - 1, disabled: currentPage <= 1 },
        { Icon: ChevronRight, label: 'Next page', target: currentPage + 1, disabled: currentPage >= totalPages },
        { Icon: ChevronsRight, label: 'Last page', target: totalPages, disabled: currentPage >= totalPages },
    ];

    return (
        <main className="flex-1 overflow-y-auto bg-background px-8 py-6">
            <h1 className="text-2xl font-bold mb-1 text-foreground">Repositories</h1>
            <p className="text-sm mb-5 text-muted-foreground">List of repositories accessible to ReviewPilot.</p>

            <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2 h-9.5 max-w-80 rounded-lg border border-border bg-card px-3 focus-within:border-ring transition-colors">
                    <Search size={14} className="text-muted-foreground" />
                    <input
                        placeholder="Search repositories"
                        value={search}
                        onChange={(e) => {
                            setSearch(e.target.value);
                            setPage(1);
                        }}
                        className="flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
                    />
                </div>
                <AddRepositoriesButton />
            </div>

            <div className="rounded-xl overflow-hidden border border-border">
                <div className="flex items-center justify-between gap-6 border-b border-border bg-muted px-4 py-2.5">
                    <button
                        className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
                        type="button"
                        onClick={() => toggleSort('name')}
                    >
                        Repository
                        {sortIcon('name')}
                    </button>
                    <button
                        className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
                        type="button"
                        onClick={() => toggleSort('lastIndexed')}
                    >
                        Last indexed
                        {sortIcon('lastIndexed')}
                    </button>
                </div>

                {isLoading ? (
                    <div className="flex items-center justify-center py-12">
                        <div className="w-5 h-5 border-2 border-border border-t-primary rounded-full animate-spin" />
                    </div>
                ) : pageRepos.length > 0 ? (
                    pageRepos.map((r) => (
                        <div
                            key={r.id}
                            className="flex items-center justify-between gap-4 px-4 py-3 transition-colors bg-card hover:bg-muted/50 border-b border-border last:border-b-0"
                        >
                            <div className="flex flex-1 min-w-0 flex-col gap-1.5">
                                <Link
                                    href={`/review-history?repo=${encodeURIComponent(r.name)}`}
                                    title="View reviews for this repository"
                                    className="text-sm font-medium hover:underline truncate text-link"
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
                                className="flex items-center gap-1 text-xs text-muted-foreground hover:underline"
                            >
                                GitHub <ExternalLink size={12} />
                            </a>
                        </div>
                    ))
                ) : (
                    <div className="flex items-center justify-center py-12 bg-card text-muted-foreground">
                        <span>{search ? 'No repositories match your search' : 'No connected repositories'}</span>
                    </div>
                )}
            </div>

            <div className="flex items-center justify-end gap-3 mt-3 text-[13px] text-muted-foreground">
                <div className="flex items-center gap-2">
                    <label htmlFor="rows-per-page">Rows per page</label>
                    <select
                        id="rows-per-page"
                        value={rowsPerPage}
                        onChange={(e) => {
                            setRowsPerPage(Number(e.target.value));
                            setPage(1);
                        }}
                        className="rounded cursor-pointer border border-border bg-card px-2 py-1 text-foreground outline-none"
                    >
                        {PAGE_SIZES.map((n) => (
                            <option key={n} value={n}>
                                {n}
                            </option>
                        ))}
                    </select>
                </div>
                <span>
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
                            className="flex items-center justify-center size-6.5 rounded hover:bg-muted hover:text-foreground disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                            <Icon size={14} />
                        </button>
                    ))}
                </div>
            </div>
        </main>
    );
}
