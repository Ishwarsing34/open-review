'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchReviewEvents, fetchStreamTicket, type ReviewEventItem, reviewKeys } from './review';

export interface ReviewEvent {
    /** ReviewEvent.seq: global, monotonic. The merge key. */
    seq: number;
    id?: string;
    reviewId: string;
    runId: string | null;
    type: string;
    queueName: string;
    stage: string;
    status: 'pending' | 'success' | 'error';
    message: string;
    details?: Record<string, unknown>;
    timestamp: string;
}

const STREAMING_URL = process.env.NEXT_PUBLIC_STREAMING_URL || 'http://localhost:5002';

/** Events after which a run does not change (mirror of FINAL_REVIEW_EVENTS in @repo/queue). */
export const FINAL_EVENT_TYPES = new Set(['REVIEW_COMPLETED', 'REVIEW_FAILED', 'REVIEW_SUPERSEDED']);

const MAX_BACKOFF_MS = 30_000;

function parseDetails(details: unknown): Record<string, unknown> | undefined {
    if (!details) return undefined;
    if (typeof details === 'object') return details as Record<string, unknown>;
    try {
        return JSON.parse(String(details));
    } catch {
        return undefined;
    }
}

function fromSaved(e: ReviewEventItem): ReviewEvent {
    return {
        seq: e.seq,
        id: e.id,
        reviewId: e.reviewId,
        runId: e.runId,
        type: e.type,
        queueName: e.queueName ?? '',
        stage: e.stage ?? '',
        status: e.status as ReviewEvent['status'],
        message: e.message,
        details: parseDetails(e.details),
        timestamp: new Date(e.createdAt).toISOString(),
    };
}

function fromLive(data: Record<string, unknown>): ReviewEvent | null {
    if (typeof data.seq !== 'number') return null; // only DB-backed events can be merged safely
    return {
        seq: data.seq,
        id: data.id as string | undefined,
        reviewId: String(data.reviewId ?? ''),
        runId: (data.runId as string | undefined) ?? null,
        type: String(data.type ?? ''),
        queueName: String(data.queueName ?? ''),
        stage: String(data.stage ?? ''),
        status: (data.status as ReviewEvent['status']) ?? 'pending',
        message: String(data.message ?? ''),
        details: parseDetails(data.details),
        timestamp: typeof data.createdAt === 'string' ? data.createdAt : new Date().toISOString(),
    };
}

/** Merges by seq: duplicates are dropped, order is always by seq, whatever arrives first. */
export function mergeEvents(current: ReviewEvent[], incoming: ReviewEvent[]): ReviewEvent[] {
    if (incoming.length === 0) return current;
    const bySeq = new Map(current.map((e) => [e.seq, e]));
    let changed = false;
    for (const e of incoming) {
        if (!bySeq.has(e.seq)) {
            bySeq.set(e.seq, e);
            changed = true;
        }
    }
    return changed ? [...bySeq.values()].sort((a, b) => a.seq - b.seq) : current;
}

interface UseReviewEventsOptions {
    reviewId: string;
    /**
     * Whether a run may still produce events. While false no stream is opened (saved events are still loaded).
     * Pass `isRunActive(review.status)`.
     */
    live: boolean;
    onEvent?: (event: ReviewEvent) => void;
}

/**
 * Saved events plus the live stream, merged by seq. Loading and streaming may interleave in any order without
 * losing or duplicating events. On every (re)connect the saved events are fetched again to fill gaps. Reconnects
 * back off 1 s, 2 s, 4 s … 30 s and stop once the run is final. A final event refreshes the review queries.
 */
export function useReviewEvents({ reviewId, live, onEvent }: UseReviewEventsOptions) {
    const queryClient = useQueryClient();
    const [events, setEvents] = useState<ReviewEvent[]>([]);
    const [isConnected, setIsConnected] = useState(false);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const onEventRef = useRef(onEvent);
    onEventRef.current = onEvent;

    const ingest = useCallback(
        (incoming: ReviewEvent[]) => {
            setEvents((prev) => {
                const next = mergeEvents(prev, incoming);
                if (next !== prev) {
                    const known = new Set(prev.map((e) => e.seq));
                    for (const e of incoming) if (!known.has(e.seq)) onEventRef.current?.(e);
                }
                return next;
            });
            if (incoming.some((e) => FINAL_EVENT_TYPES.has(e.type))) {
                void queryClient.invalidateQueries({ queryKey: reviewKeys.detail(reviewId) });
                void queryClient.invalidateQueries({ queryKey: reviewKeys.historyAll });
                void queryClient.invalidateQueries({ queryKey: reviewKeys.stats });
            }
        },
        [queryClient, reviewId],
    );

    const loadSaved = useCallback(async () => {
        try {
            const saved = await fetchReviewEvents(reviewId);
            ingest(saved.map(fromSaved));
        } catch (err) {
            console.error('Failed to fetch saved events:', err);
        } finally {
            setIsLoading(false);
        }
    }, [reviewId, ingest]);

    // Saved history, independent of the stream (a finished review never opens one).
    useEffect(() => {
        setEvents([]);
        setIsLoading(true);
        void loadSaved();
    }, [loadSaved]);

    useEffect(() => {
        if (!live || !reviewId) {
            setIsConnected(false);
            return;
        }

        let source: EventSource | null = null;
        let timer: ReturnType<typeof setTimeout> | null = null;
        let attempt = 0;
        let cancelled = false;

        const scheduleReconnect = () => {
            if (cancelled) return;
            const delay = Math.min(1000 * 2 ** attempt, MAX_BACKOFF_MS);
            attempt += 1;
            timer = setTimeout(connect, delay);
        };

        async function connect() {
            if (cancelled) return;
            let ticket: string;
            try {
                ticket = (await fetchStreamTicket(reviewId)).ticket;
            } catch (err) {
                const status = (err as { status?: number }).status;
                setError(status === 404 ? 'Review not found' : 'Could not open the live stream');
                if (status !== 404 && status !== 401) scheduleReconnect();
                return;
            }
            if (cancelled) return;

            source = new EventSource(
                `${STREAMING_URL}/stream/${encodeURIComponent(reviewId)}?ticket=${encodeURIComponent(ticket)}`,
            );

            source.onopen = () => {
                attempt = 0;
                setIsConnected(true);
                setError(null);
                // Anything published while we were disconnected is in the DB: fetch and merge.
                void loadSaved();
            };

            source.onmessage = (message) => {
                try {
                    const data = JSON.parse(message.data);
                    if (data.type === 'connected') return;
                    const event = fromLive(data);
                    if (event) ingest([event]);
                } catch {
                    console.error('Failed to parse SSE event');
                }
            };

            source.onerror = () => {
                source?.close();
                source = null;
                setIsConnected(false);
                setError('Connection lost, reconnecting…');
                scheduleReconnect();
            };
        }

        void connect();

        return () => {
            cancelled = true;
            source?.close();
            if (timer) clearTimeout(timer);
            setIsConnected(false);
        };
    }, [live, reviewId, ingest, loadSaved]);

    return { events, isConnected, isLoading, error };
}
