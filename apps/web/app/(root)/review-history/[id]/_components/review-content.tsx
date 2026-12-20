'use client';

import { ArrowDown, Expand, ExternalLink } from 'lucide-react';
import { lazy, memo, Suspense, useCallback, useMemo, useState } from 'react';
import type { Components } from 'react-markdown';
import ReactMarkdown from 'react-markdown';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { vscDarkPlus } from 'react-syntax-highlighter/dist/esm/styles/prism';
import remarkGfm from 'remark-gfm';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { isRunActive, type ReviewCommentItem, type ReviewDetail, type ReviewRunItem, useReview } from '@/lib/review';
import type { ReviewEvent } from '@/lib/use-review-events';
import { useReviewEvents } from '@/lib/use-review-events';
import { formatMs, timeAgo } from '@/lib/utils';
import type { ProcessedEvent } from './constants';
import { EventList } from './event-list';
import { ReviewHeader } from './review-header';

const ReviewInfo = lazy(() => import('./review-info').then((mod) => ({ default: mod.ReviewInfo })));
const EventDetails = lazy(() => import('./event-details').then((mod) => ({ default: mod.EventDetails })));

type Props = {
    id: string;
};

const MemoizedReviewHeader = memo(ReviewHeader);
const MemoizedReviewInfo = memo(ReviewInfo);
const MemoizedEventList = memo(EventList);
const MemoizedEventDetails = memo(EventDetails);

const runStatusClasses = (status: string) =>
    isRunActive(status)
        ? 'border-amber-200 bg-amber-50 text-amber-700'
        : status === 'completed'
          ? 'border-green-200 bg-green-50 text-green-700'
          : status === 'failed'
            ? 'border-red-200 bg-red-50 text-red-700'
            : 'border-neutral-200 bg-neutral-100 text-neutral-500';

const RunHistory = ({
    runs,
    selectedId,
    onSelect,
}: {
    runs: ReviewRunItem[];
    selectedId: string | undefined;
    onSelect: (id: string) => void;
}) => (
    <div className="border-b border-neutral-200">
        <div className="flex gap-2 overflow-x-auto px-4 py-2">
            {runs.map((run) => (
                <button
                    key={run.id}
                    type="button"
                    onClick={() => onSelect(run.id)}
                    className={`flex shrink-0 flex-col gap-1 rounded-md border px-2.5 py-1.5 text-left text-xs transition-colors ${
                        run.id === selectedId
                            ? 'border-neutral-800 bg-neutral-100'
                            : 'border-neutral-200 hover:bg-neutral-100/60'
                    }`}
                >
                    <div className="flex items-center gap-2">
                        <span className="font-medium text-black">{run.headSha.slice(0, 7)}</span>
                        <span className="rounded border border-neutral-200 bg-white px-1.5 text-[10px] text-neutral-600">
                            {run.kind === 'incremental' ? 'Incremental' : 'Full'}
                        </span>
                        <span
                            className={`rounded border px-1.5 text-[10px] capitalize ${runStatusClasses(run.status)}`}
                        >
                            {run.status}
                        </span>
                    </div>
                    <div className="flex items-center gap-2 text-[11px] text-neutral-500">
                        <span>{timeAgo(run.createdAt)}</span>
                        {run.stats?.durationMs !== undefined && <span>{formatMs(run.stats.durationMs)}</span>}
                        {run.stats?.inlineComments !== undefined && <span>{run.stats.inlineComments} comments</span>}
                    </div>
                </button>
            ))}
        </div>
    </div>
);

export const ReviewContent = ({ id }: Props) => {
    const { data: review } = useReview(id);
    const { events, isConnected, isLoading, error } = useReviewEvents({
        reviewId: id,
        live: isRunActive(review?.status),
    });

    const [pickedRunId, setPickedRunId] = useState<string | null>(null);
    const [selectedSeq, setSelectedSeq] = useState<number | null>(null);
    const [now] = useState(() => Date.now());

    const runs = review?.runs ?? [];
    // Follow the latest run unless the user picked one.
    const selectedRun = runs.find((r) => r.id === pickedRunId) ?? runs[0];

    const runEvents = useMemo(
        () => events.filter((e) => (selectedRun ? e.runId === selectedRun.id : e.runId === null)),
        [events, selectedRun],
    );

    const { totalMs, queuedAt, startedAt } = useMemo(() => {
        if (runEvents.length === 0) return { totalMs: 0, queuedAt: null, startedAt: null };
        const first = runEvents[0].timestamp;
        const last = runEvents[runEvents.length - 1].timestamp;
        const started = runEvents.find((e) => e.type === 'REVIEW_STARTED')?.timestamp ?? first;
        return {
            totalMs: new Date(last).getTime() - new Date(first).getTime(),
            queuedAt: first,
            startedAt: started,
        };
    }, [runEvents]);

    const processedEvents = useMemo<ProcessedEvent[]>(() => {
        if (runEvents.length === 0) return [];

        const startTime = new Date(runEvents[0].timestamp).getTime();
        const lastTime = new Date(runEvents[runEvents.length - 1].timestamp).getTime();
        const totalDuration = Math.max(lastTime - startTime, 1000);

        return runEvents.map((event, index) => {
            const currentTime = new Date(event.timestamp).getTime();
            const nextTs = runEvents[index + 1]?.timestamp;
            const nextTime = nextTs ? new Date(nextTs).getTime() : event.status === 'pending' ? now : currentTime + 500;

            const startOffset = ((currentTime - startTime) / totalDuration) * 100;
            const durationMs = nextTime - currentTime;
            const rawWidth = (durationMs / totalDuration) * 100;
            const width = Math.min(Math.max(rawWidth, 2), 100 - startOffset);

            return { ...event, startOffset, width, durationMs };
        });
    }, [runEvents, now]);

    const selectedEvent = useMemo(
        () => processedEvents.find((e) => e.seq === selectedSeq) ?? null,
        [processedEvents, selectedSeq],
    );

    const handleEventSelect = useCallback((event: ReviewEvent) => {
        setSelectedSeq(event.seq);
    }, []);

    const handleRunSelect = useCallback((runId: string) => {
        setPickedRunId(runId);
        setSelectedSeq(null);
    }, []);

    return (
        <div className="h-full text-neutral-300 selection:bg-orange-500/30 p-6 font-mono">
            <div className="mx-auto max-w-7xl flex flex-col border rounded-lg border-neutral-200">
                <MemoizedReviewHeader
                    isLoading={isLoading}
                    isLive={isConnected}
                    error={error}
                    repositoryFullName={review?.repository?.fullName}
                    prUrl={review?.prUrl}
                />

                {runs.length > 0 && <RunHistory runs={runs} selectedId={selectedRun?.id} onSelect={handleRunSelect} />}
                {selectedRun?.status === 'failed' && selectedRun.error && (
                    <div className="border-b border-red-200 bg-red-50 px-4 py-2 text-xs text-red-700 break-words">
                        {selectedRun.error}
                    </div>
                )}

                <div className="grid grid-cols-2 border-b border-neutral-200">
                    <div className="border-r border-neutral-200 flex flex-col">
                        <div className="h-[141px] border-b border-neutral-200 flex flex-col justify-between">
                            <MemoizedReviewInfo
                                prNumber={review?.prNumber ?? id}
                                repositoryFullName={review?.repository?.fullName ?? 'Unknown'}
                                totalMs={totalMs}
                                queuedAt={queuedAt}
                                startedAt={startedAt}
                                prUrl={review?.prUrl}
                            />

                            <div className="px-2.5 py-2">
                                <button
                                    type="button"
                                    className="flex items-center gap-2 px-1.5 cursor-pointer w-fit text-black"
                                >
                                    <span className="text-black text-sm font-medium">Trace</span>
                                    <ArrowDown size={14} />
                                </button>
                            </div>
                        </div>

                        <Suspense fallback={<EventListSkeleton />}>
                            <MemoizedEventList
                                events={processedEvents}
                                isLoading={isLoading}
                                selectedSeq={selectedSeq}
                                onEventSelect={handleEventSelect}
                            />
                        </Suspense>
                    </div>

                    <Suspense fallback={<EventDetailsSkeleton />}>
                        <MemoizedEventDetails selectedEvent={selectedEvent} />
                    </Suspense>
                </div>
                <PReviewAndComments review={review} />
            </div>
        </div>
    );
};

type PReviewAndCommentsProps = {
    review: ReviewDetail | undefined;
};

const markdownComponents: Components = {
    code({ className, children, ...props }) {
        const match = /language-(\w+)/.exec(className || '');
        const isInline = !match;

        return isInline ? (
            <code className="px-1.5 py-0.5 bg-neutral-100 rounded text-sm text-neutral-800 font-mono" {...props}>
                {children}
            </code>
        ) : (
            <SyntaxHighlighter style={vscDarkPlus} language={match[1]} PreTag="div" className="rounded-md my-2 text-sm">
                {String(children).replace(/\n$/, '')}
            </SyntaxHighlighter>
        );
    },
    p({ children }) {
        return <p className="mb-3 text-neutral-700 leading-relaxed">{children}</p>;
    },
    h1({ children }) {
        return <h1 className="text-xl font-semibold text-neutral-900 mb-3 mt-4">{children}</h1>;
    },
    h2({ children }) {
        return <h2 className="text-lg font-semibold text-neutral-900 mb-2 mt-3">{children}</h2>;
    },
    h3({ children }) {
        return <h3 className="text-base font-semibold text-neutral-900 mb-2 mt-2">{children}</h3>;
    },
    ul({ children }) {
        return <ul className="list-disc list-inside mb-3 text-neutral-700 space-y-1">{children}</ul>;
    },
    ol({ children }) {
        return <ol className="list-decimal list-inside mb-3 text-neutral-700 space-y-1">{children}</ol>;
    },
    li({ children }) {
        return <li className="text-neutral-700">{children}</li>;
    },
    blockquote({ children }) {
        return (
            <blockquote className="border-l-4 border-neutral-300 pl-4 my-3 italic text-neutral-600">
                {children}
            </blockquote>
        );
    },
    a({ href, children }) {
        return (
            <a href={href} className="text-blue-600 hover:underline">
                {children}
            </a>
        );
    },
    strong({ children }) {
        return <strong className="font-semibold text-neutral-900">{children}</strong>;
    },
    table({ children }) {
        return (
            <div className="overflow-x-auto my-3">
                <table className="w-full text-sm border-collapse border border-neutral-200">{children}</table>
            </div>
        );
    },
    th({ children }) {
        return (
            <th className="border border-neutral-200 bg-neutral-50 px-2 py-1 text-left font-semibold text-neutral-900">
                {children}
            </th>
        );
    },
    td({ children }) {
        return <td className="border border-neutral-200 px-2 py-1 text-neutral-700">{children}</td>;
    },
    em({ children }) {
        return <em className="italic">{children}</em>;
    },
};

const SeverityBadge = ({ severity }: { severity: string }) => {
    const colors: Record<string, string> = {
        critical: 'bg-red-100 text-red-700 border-red-200',
        warning: 'bg-amber-100 text-amber-700 border-amber-200',
        suggestion: 'bg-blue-100 text-blue-700 border-blue-200',
    };
    const colorClass = colors[severity.toLowerCase()] || colors.suggestion;

    return <span className={`px-2 py-0.5 text-xs font-medium rounded border ${colorClass}`}>{severity}</span>;
};

const StateBadge = ({ state }: { state: string }) => {
    const colors: Record<string, string> = {
        open: 'bg-neutral-100 text-neutral-700 border-neutral-200',
        resolved: 'bg-green-100 text-green-700 border-green-200',
        outdated: 'bg-neutral-100 text-neutral-500 border-neutral-200',
    };
    return (
        <span className={`px-2 py-0.5 text-xs rounded border capitalize ${colors[state] ?? colors.open}`}>{state}</span>
    );
};

const COMMENT_TABS = ['open', 'resolved', 'outdated', 'all'] as const;
type CommentTab = (typeof COMMENT_TABS)[number];

const CommentsPanel = ({ comments }: { comments: ReviewCommentItem[] }) => {
    const [tab, setTab] = useState<CommentTab>('open');

    const counts = useMemo(() => {
        const c: Record<CommentTab, number> = { open: 0, resolved: 0, outdated: 0, all: comments.length };
        for (const comment of comments) {
            if (comment.state === 'open' || comment.state === 'resolved' || comment.state === 'outdated') {
                c[comment.state] += 1;
            }
        }
        return c;
    }, [comments]);

    const visible = tab === 'all' ? comments : comments.filter((c) => c.state === tab);

    return (
        <div>
            <div className="flex items-center gap-1 px-4 h-[41px] border-b border-neutral-200">
                <h3 className="text-sm font-semibold text-neutral-900 mr-2">Comments</h3>
                {COMMENT_TABS.map((t) => (
                    <button
                        key={t}
                        type="button"
                        onClick={() => setTab(t)}
                        className={`rounded px-2 py-1 text-xs capitalize transition-colors ${
                            tab === t
                                ? 'bg-neutral-200/70 text-black font-medium'
                                : 'text-neutral-500 hover:bg-neutral-100'
                        }`}
                    >
                        {t} ({counts[t]})
                    </button>
                ))}
            </div>
            <div className="text-sm px-4 py-3 overflow-auto max-h-[400px] space-y-3">
                {visible.length > 0 ? (
                    visible.map((comment) => (
                        <div key={comment.id} className="border border-neutral-200 rounded p-2 bg-neutral-50">
                            <div className="flex items-center justify-between gap-2 mb-2">
                                <span className="text-xs font-mono text-neutral-600 truncate">
                                    {comment.path}:{comment.line}
                                </span>
                                <div className="flex items-center gap-1.5 shrink-0">
                                    <SeverityBadge severity={comment.severity} />
                                    <StateBadge state={comment.state} />
                                </div>
                            </div>
                            <p className="font-medium text-neutral-900 mb-1">{comment.title}</p>
                            <div className="text-neutral-700">
                                <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                                    {stripMarkers(comment.body)}
                                </ReactMarkdown>
                            </div>
                            {comment.url && (
                                <a
                                    href={comment.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 text-xs text-blue-600 hover:underline"
                                >
                                    View on GitHub <ExternalLink size={11} />
                                </a>
                            )}
                        </div>
                    ))
                ) : (
                    <p className="text-neutral-500">{tab === 'all' ? 'No comments yet' : `No ${tab} comments`}</p>
                )}
            </div>
        </div>
    );
};

/** Removes hidden HTML comments (summary and fingerprint markers) that GitHub hides but markdown shows. */
const stripMarkers = (text: string) => text.replace(/<!--[\s\S]*?-->/g, '').trim();

const PReviewAndComments = ({ review }: PReviewAndCommentsProps) => {
    if (!review) return null;
    const summary = stripMarkers(review.summary ?? '') || 'No review available';

    return (
        <div className="">
            <div className="grid grid-cols-2">
                <div className="border-r border-neutral-200">
                    <div className="flex items-center justify-between px-4 py-2 border-b border-neutral-200">
                        <h3 className="text-sm font-semibold text-neutral-900">PR Review</h3>
                        <Dialog>
                            <DialogTrigger>
                                <span className="inline-flex rounded p-1 hover:bg-neutral-200/50 cursor-pointer text-black">
                                    <Expand size={13} />
                                </span>
                            </DialogTrigger>
                            <DialogContent className="max-w-3xl max-h-[700px] max-w-[700px] min-w-[700px] overflow-y-auto">
                                <DialogHeader>
                                    <DialogTitle className="font-mono text-sm font-medium px-4">PR Review</DialogTitle>
                                </DialogHeader>
                                <div className="text-sm overflow-y-scroll max-h-[600px] px-4">
                                    <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                                        {summary}
                                    </ReactMarkdown>
                                </div>
                            </DialogContent>
                        </Dialog>
                    </div>
                    <div className="text-sm overflow-auto px-4 max-h-100 font-mono">
                        <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                            {summary}
                        </ReactMarkdown>
                    </div>
                </div>

                <CommentsPanel comments={review.comments} />
            </div>
        </div>
    );
};

const EventListSkeleton = () => (
    <div className="flex flex-col gap-2 py-2 px-3">
        {[1, 2, 3].map((i) => (
            <div key={i} className="h-8 bg-neutral-100 rounded animate-pulse" />
        ))}
    </div>
);

const EventDetailsSkeleton = () => (
    <div className="py-2 px-4 bg-neutral-50/30">
        <div className="space-y-2">
            <div className="h-4 bg-neutral-200 rounded w-24 animate-pulse" />
            <div className="h-8 bg-neutral-200 rounded w-full animate-pulse" />
            <div className="h-8 bg-neutral-200 rounded w-full animate-pulse" />
        </div>
    </div>
);
