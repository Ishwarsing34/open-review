import {
    type ConnectionOptions,
    type JobsOptions,
    type Processor,
    Queue,
    UnrecoverableError,
    Worker,
    type WorkerOptions,
} from 'bullmq';

/** Queue names, shared by every producer and consumer. */
export const QUEUES = {
    /** One job per (repository, PR, head SHA): consumed by services/review-worker. */
    review: 'review',
    /** Repository indexing: consumed by services/repo-indexer. */
    index: 'repo-index',
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

/** Payload of a job on QUEUES.review. Small on purpose: the worker fetches everything else itself. */
export interface ReviewJobData {
    /** Our Repository.id */
    repositoryId: string;
    owner: string;
    repo: string;
    prNumber: number;
    headSha: string;
    /** GitHub's numeric installation id, as a string. */
    installationId: string;
    /** The webhook action that triggered the job (opened, synchronize, ...). */
    trigger: string;
    /** Delivery id of the webhook, for log correlation. */
    deliveryId?: string;
}

export const reviewJobId = (data: Pick<ReviewJobData, 'repositoryId' | 'prNumber' | 'headSha'>) =>
    `review:${data.repositoryId}:${data.prNumber}:${data.headSha}`;

/** Default options: retries with exponential backoff, bounded retention. */
export const DEFAULT_JOB_OPTIONS: JobsOptions = {
    attempts: 5,
    backoff: { type: 'exponential', delay: 30_000 },
    removeOnComplete: { age: 24 * 3600 },
    removeOnFail: { age: 7 * 24 * 3600 },
};

const createConnection = (): ConnectionOptions => {
    const REDIS_URL = process.env.REDIS_URL;

    if (REDIS_URL) {
        return {
            url: REDIS_URL,
            tls: { rejectUnauthorized: false },
            maxRetriesPerRequest: null,
        };
    }

    return {
        host: process.env.REDIS_HOST || 'localhost',
        port: parseInt(process.env.REDIS_PORT || '6379', 10),
        maxRetriesPerRequest: null,
    };
};

export const createQueue = (name: string, defaultJobOptions: JobsOptions = DEFAULT_JOB_OPTIONS) => {
    return new Queue(name, {
        connection: createConnection(),
        defaultJobOptions,
    });
};

export const createWorker = (
    name: string,
    processor: Processor,
    options?: Partial<Omit<WorkerOptions, 'connection'>>,
) => {
    return new Worker(name, processor, {
        connection: createConnection(),
        ...options,
        concurrency: options?.concurrency ?? 5,
    });
};

export const addJob = async (queue: Queue, name: string, data: unknown, options?: JobsOptions) => {
    return queue.add(name, data, options);
};

export const closeQueue = async (queue: Queue) => {
    await queue.close();
};

export const closeWorker = async (worker: Worker) => {
    await worker.close();
};

export { Queue, UnrecoverableError, Worker };
export type { Job, JobsOptions } from 'bullmq';

export * from './events.js';
