'use client';

import { ArrowRight, Calendar, ExternalLink, Github, GitPullRequest } from 'lucide-react';
import Link from 'next/link';
import { isRunActive, type ReviewListItem } from '@/lib/review';
import { cn, timeAgo } from '@/lib/utils';

const StatusBadge = ({ status }: { status: string }) => {
    const active = isRunActive(status);
    const tone = active
        ? { dot: 'bg-amber-500 animate-pulse', box: 'border-amber-200 bg-amber-50 text-amber-700' }
        : status === 'completed'
          ? { dot: 'bg-emerald-500', box: 'border-green-200 bg-green-50 text-green-700' }
          : status === 'failed'
            ? { dot: 'bg-red-500', box: 'border-red-200 bg-red-50 text-red-700' }
            : { dot: 'bg-neutral-400', box: 'border-neutral-200 bg-neutral-50 text-neutral-500' };
    return (
        <div className={cn('flex items-center gap-1.5 px-2 py-0.5 rounded-full border', tone.box)}>
            <div className={cn('w-1.5 h-1.5 rounded-full', tone.dot)} />
            {status.toUpperCase()}
        </div>
    );
};

const IssueCounts = ({ openIssues }: { openIssues: ReviewListItem['openIssues'] }) => {
    const { critical, warning, suggestion } = openIssues;
    if (critical + warning + suggestion === 0) {
        return <span className="text-[11px] font-mono text-neutral-400">No open issues</span>;
    }
    return (
        <div className="flex items-center gap-2 text-[11px] font-mono">
            {critical > 0 && (
                <span className="px-1.5 py-0.5 rounded border border-red-200 bg-red-50 text-red-700">
                    {critical} critical
                </span>
            )}
            {warning > 0 && (
                <span className="px-1.5 py-0.5 rounded border border-amber-200 bg-amber-50 text-amber-700">
                    {warning} warning
                </span>
            )}
            {suggestion > 0 && (
                <span className="px-1.5 py-0.5 rounded border border-blue-200 bg-blue-50 text-blue-700">
                    {suggestion} suggestion
                </span>
            )}
        </div>
    );
};

export const Review = ({ review }: { review: ReviewListItem }) => {
    return (
        <section className="relative max-w-full">
            <div className="shadow-[0px_0.75px_0px_0px_rgba(0,0,0,0.08)_inset] rounded-t-lg border border-neutral-200 px-3 py-4 bg-white flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2 px-1">
                    <div className="flex items-center gap-2 text-neutral-500 min-w-0">
                        <Github size={14} className="shrink-0" />
                        <span className="text-xs font-mono truncate">{review.repository.fullName}</span>
                    </div>
                    <div className="text-[11px] font-mono shrink-0">
                        <StatusBadge status={review.status} />
                    </div>
                </div>
                <div className="flex items-center gap-2 px-1 min-w-0">
                    <GitPullRequest size={14} className="text-orange-500 shrink-0" />
                    <Link
                        href={`/review-history/${review.id}`}
                        className="text-xs font-medium text-neutral-800 font-mono truncate hover:underline"
                    >
                        PR #{review.prNumber}: {review.prTitle}
                    </Link>
                    <a
                        href={review.prUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label="Open pull request on GitHub"
                        className="text-neutral-400 hover:text-neutral-900 shrink-0"
                    >
                        <ExternalLink size={12} />
                    </a>
                </div>
                <div className="px-1">
                    <IssueCounts openIssues={review.openIssues} />
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-[11px] font-mono text-neutral-500">
                    {review.latestRun && (
                        <span className="px-1.5 py-0.5 rounded bg-neutral-100 text-neutral-700">
                            {review.latestRun.headSha.slice(0, 7)}
                        </span>
                    )}
                    {review.runCount > 1 && <span>{review.runCount} reviews</span>}
                    <span className="flex items-center gap-1.5 whitespace-nowrap">
                        <Calendar size={12} />
                        {timeAgo(review.updatedAt)}
                    </span>
                </div>
            </div>
            <div className="px-3 py-4 bg-white border border-neutral-200 border-t-0 rounded-b-lg">
                <div className="flex justify-between items-center">
                    <Link
                        href={`/review-history/${review.id}`}
                        className="flex items-center gap-2 text-[11px] font-mono text-neutral-500 hover:text-neutral-900 transition-colors uppercase tracking-widest"
                    >
                        View Details <ArrowRight size={12} />
                    </Link>
                    <a
                        href={review.prUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-2 text-[11px] font-mono text-neutral-500 hover:text-neutral-900 transition-colors uppercase tracking-widest"
                    >
                        Source Context <ExternalLink size={12} />
                    </a>
                </div>
            </div>
        </section>
    );
};
