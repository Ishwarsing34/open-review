import prisma from '@repo/db';
import { redis } from '@repo/redis';
import type { GitHubRepository, GitHubStats } from '@repo/types';
import { Octokit } from 'octokit';
import { ensureDefaultBranch, queueIndexing } from '../webhook/handlers/indexing.js';

const STATS_CACHE_TTL = 30 * 60;
const REPOS_CACHE_TTL = 15 * 60;

async function fetchRepoMetadata(accessToken: string, owner: string, repo: string) {
    const res = await fetch(`https://api.github.com/repos/${owner}/${repo}`, {
        headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/vnd.github+json',
        },
    });
    if (!res.ok) throw new Error('Failed to fetch repo metadata');
    return res.json();
}

export async function connectRepository(userId: string, owner: string, repo: string) {
    const account = await prisma.account.findFirst({
        where: { userId, providerId: 'github' },
        select: { accessToken: true },
    });
    if (!account?.accessToken) {
        throw new Error('GitHub account not connected');
    }

    const installation = await prisma.installation.findFirst({
        where: { userId },
    });
    if (!installation) {
        throw new Error('GitHub App not installed. Please install the bot first.');
    }

    const repoData = await fetchRepoMetadata(account.accessToken, owner, repo);

    const repository = await prisma.repository.create({
        data: {
            githubId: String(repoData.id),
            name: repo,
            owner,
            fullName: `${owner}/${repo}`,
            url: `https://github.com/${owner}/${repo}`,
            defaultBranch: repoData.default_branch,
            isPrivate: repoData.private,
            userId,
            installationId: installation.id,
        },
    });

    const branch = await ensureDefaultBranch(repository.id, repoData.default_branch || 'main');
    await queueIndexing(repository, branch.id, installation.installationId);

    return repository;
}

export interface ConnectedRepository {
    id: string;
    name: string;
    owner: string;
    fullName: string;
    url: string;
    isPrivate: boolean;
    defaultBranch: string;
    createdAt: Date;
    /** Only the default branch is indexed. */
    indexing: {
        branch: string;
        /** indexing | indexed | failed | null (never indexed) */
        status: string | null;
        lastIndexedAt: Date | null;
        commitSha: string | null;
        indexedFiles: number;
        failedFiles: number;
        /** The newest indexing job: pending | processing | completed | failed */
        lastJob: { id: string; status: string; error: string | null; createdAt: Date; nextRetryAt: Date | null } | null;
    } | null;
}

export async function getConnectedRepositories(userId: string): Promise<ConnectedRepository[]> {
    const repositories = await prisma.repository.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        select: {
            id: true,
            name: true,
            owner: true,
            fullName: true,
            url: true,
            isPrivate: true,
            defaultBranch: true,
            createdAt: true,
            branches: {
                where: { isDefault: true },
                take: 1,
                select: {
                    id: true,
                    name: true,
                    indexingStatus: true,
                    lastIndexedAt: true,
                    latestCommitSha: true,
                    indexingJobs: {
                        orderBy: { createdAt: 'desc' },
                        take: 1,
                        select: { id: true, status: true, errorMessage: true, createdAt: true, nextRetryAt: true },
                    },
                },
            },
        },
    });

    const branchIds = repositories.flatMap((r) => r.branches.map((b) => b.id));
    const fileCounts = branchIds.length
        ? await prisma.indexedFile.groupBy({
              by: ['branchId', 'status'],
              where: { branchId: { in: branchIds } },
              _count: { _all: true },
          })
        : [];
    const count = (branchId: string, status: string) =>
        fileCounts.find((g) => g.branchId === branchId && g.status === status)?._count._all ?? 0;

    return repositories.map(({ branches, ...repo }) => {
        const b = branches[0];
        const job = b?.indexingJobs[0];
        return {
            ...repo,
            indexing: b
                ? {
                      branch: b.name,
                      status: b.indexingStatus,
                      lastIndexedAt: b.lastIndexedAt,
                      commitSha: b.latestCommitSha || null,
                      indexedFiles: count(b.id, 'indexed'),
                      failedFiles: count(b.id, 'failed'),
                      lastJob: job
                          ? {
                                id: job.id,
                                status: job.status,
                                error: job.errorMessage,
                                createdAt: job.createdAt,
                                nextRetryAt: job.nextRetryAt,
                            }
                          : null,
                  }
                : null,
        };
    });
}

export class ReindexError extends Error {
    constructor(
        message: string,
        readonly status: 404 | 409,
    ) {
        super(message);
    }
}

/**
 * Queues a sync of the repository's default branch. A sync only embeds files that changed, so this is cheap
 * when the index is current. Refused while another job for the branch is still pending or running.
 */
export async function reindexRepository(userId: string, repositoryId: string) {
    const repository = await prisma.repository.findFirst({
        where: { id: repositoryId, userId },
        include: { installation: { select: { installationId: true } } },
    });
    if (!repository) throw new ReindexError('Repository not found', 404);

    const branch = await ensureDefaultBranch(repository.id, repository.defaultBranch || 'main');
    const active = await prisma.repoIndexingJob.findFirst({
        where: {
            branchId: branch.id,
            status: { in: ['pending', 'processing'] },
            // A job untouched for 2 hours is abandoned (e.g. queued by older code), unless it waits for a quota reset.
            OR: [{ updatedAt: { gt: new Date(Date.now() - 2 * 60 * 60 * 1000) } }, { nextRetryAt: { gt: new Date() } }],
        },
        orderBy: { createdAt: 'desc' },
    });
    if (active) throw new ReindexError('Indexing is already queued or running for this repository', 409);

    const job = await queueIndexing(repository, branch.id, repository.installation.installationId);
    return { jobId: job.id, branch: branch.name };
}

export async function getGitHubStats(userId: string): Promise<GitHubStats> {
    const cacheKey = `github:stats:${userId}`;
    const cached = await redis.get(cacheKey);
    if (cached) {
        return JSON.parse(cached);
    }

    const account = await prisma.account.findFirst({
        where: { userId, providerId: 'github' },
        select: { accessToken: true },
    });

    if (!account?.accessToken) {
        throw new Error('GitHub account not connected');
    }

    const octokit = new Octokit({ auth: account.accessToken });

    const query = `
      query ($login: String!) {
        user(login: $login) {
          repositories(first: 100, orderBy: {field: CREATED_AT, direction: DESC}) {
            totalCount
            nodes {
              createdAt
            }
          }
          contributionsCollection {
            contributionCalendar {
              totalContributions
              weeks {
                contributionDays {
                  contributionCount
                  date
                }
              }
            }
          }
        }
      }
    `;

    const { viewer } = await octokit.graphql<{ viewer: { login: string } }>(`{ viewer { login } }`);

    const data = await octokit.graphql<{
        user: {
            repositories: { totalCount: number; nodes: { createdAt: string }[] };
            contributionsCollection: {
                contributionCalendar: {
                    totalContributions: number;
                    weeks: { contributionDays: { contributionCount: number; date: string }[] }[];
                };
            };
        };
    }>(query, { login: viewer.login });

    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const repos = data.user.repositories.nodes;
    const totalRepos = data.user.repositories.totalCount;
    const reposThisMonth = repos.filter((r) => new Date(r.createdAt) >= startOfMonth).length;

    const repoTrendMap: Record<string, number> = {};
    const commitTrendMap: Record<string, number> = {};

    for (let i = 0; i < 12; i++) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        const key = d.toISOString().slice(0, 7);
        repoTrendMap[key] = 0;
        commitTrendMap[key] = 0;
    }

    repos.forEach((repo) => {
        const key = repo.createdAt.slice(0, 7);

        if (key in repoTrendMap) {
            repoTrendMap[key] = (repoTrendMap[key] ?? 0) + 1;
        }
    });

    const allDays = data.user.contributionsCollection.contributionCalendar.weeks.flatMap((w) => w.contributionDays);

    let commitsThisWeek = 0;
    const monday = new Date(now);
    monday.setDate(now.getDate() - ((now.getDay() + 6) % 7));
    monday.setHours(0, 0, 0, 0);

    allDays.forEach((day) => {
        const date = new Date(day.date);
        const monthKey = day.date.slice(0, 7);

        if (monthKey in commitTrendMap) {
            commitTrendMap[monthKey] = (commitTrendMap[monthKey] ?? 0) + day.contributionCount;
        }

        if (date >= monday) {
            commitsThisWeek += day.contributionCount;
        }
    });

    const stats: GitHubStats = {
        repos: {
            total: totalRepos,
            thisMonth: reposThisMonth,
            trend: Object.entries(repoTrendMap)
                .map(([month, count]) => ({ month, count }))
                .sort((a, b) => a.month.localeCompare(b.month)),
        },
        commits: {
            total: data.user.contributionsCollection.contributionCalendar.totalContributions,
            thisWeek: commitsThisWeek,
            trend: Object.entries(commitTrendMap)
                .map(([month, count]) => ({ month, count }))
                .sort((a, b) => a.month.localeCompare(b.month)),
        },
    };

    await redis.setex(cacheKey, STATS_CACHE_TTL, JSON.stringify(stats));

    return stats;
}

export interface PaginatedRepositories {
    repositories: GitHubRepository[];
    pageInfo: {
        hasNextPage: boolean;
        endCursor: string | null;
    };
}

export async function getAllRepositories(userId: string, cursor?: string): Promise<PaginatedRepositories> {
    const cacheKey = cursor ? `github:repositories:${userId}:${cursor}` : `github:repositories:${userId}`;

    if (!cursor) {
        const cached = await redis.get(cacheKey);
        if (cached) {
            return JSON.parse(cached);
        }
    }

    const account = await prisma.account.findFirst({
        where: { userId, providerId: 'github' },
        select: { accessToken: true },
    });

    if (!account?.accessToken) {
        throw new Error('GitHub account not connected');
    }

    const octokit = new Octokit({ auth: account.accessToken });

    const { viewer } = await octokit.graphql<{ viewer: { login: string } }>(`{ viewer { login } }`);

    const data = await octokit.graphql<{
        user: {
            repositories: {
                nodes: {
                    id: string;
                    name: string;
                    nameWithOwner: string;
                    description: string | null;
                    isPrivate: boolean;
                    url: string;
                    primaryLanguage: { name: string } | null;
                    stargazerCount: number;
                    forkCount: number;
                    issues: { totalCount: number };
                    watchers: { totalCount: number };
                    defaultBranchRef: { name: string } | null;
                    createdAt: string;
                    updatedAt: string;
                    pushedAt: string | null;
                }[];
                pageInfo: { hasNextPage: boolean; endCursor: string };
            };
        };
    }>(
        `query ($login: String!, $cursor: String) {
            user(login: $login) {
                repositories(first: 100, orderBy: {field: PUSHED_AT, direction: DESC}, after: $cursor) {
                    nodes {
                        id
                        name
                        nameWithOwner
                        description
                        isPrivate
                        url
                        primaryLanguage { name }
                        stargazerCount
                        forkCount
                        issues { totalCount }
                        watchers { totalCount }
                        defaultBranchRef { name }
                        createdAt
                        updatedAt
                        pushedAt
                    }
                    pageInfo { hasNextPage endCursor }
                }
            }
        }`,
        { login: viewer.login, cursor },
    );

    const repositories: GitHubRepository[] = data.user.repositories.nodes.map((repo) => ({
        id: repo.id,
        name: repo.name,
        fullName: repo.nameWithOwner,
        description: repo.description,
        private: repo.isPrivate,
        htmlUrl: repo.url,
        language: repo.primaryLanguage?.name ?? null,
        stargazersCount: repo.stargazerCount,
        forksCount: repo.forkCount,
        openIssuesCount: repo.issues.totalCount,
        watchersCount: repo.watchers.totalCount,
        defaultBranch: repo.defaultBranchRef?.name ?? 'main',
        createdAt: repo.createdAt,
        updatedAt: repo.updatedAt,
        pushedAt: repo.pushedAt,
    }));

    await redis.setex(
        cacheKey,
        REPOS_CACHE_TTL,
        JSON.stringify({
            repositories,
            pageInfo: {
                hasNextPage: data.user.repositories.pageInfo.hasNextPage,
                endCursor: data.user.repositories.pageInfo.endCursor,
            },
        }),
    );

    return {
        repositories,
        pageInfo: {
            hasNextPage: data.user.repositories.pageInfo.hasNextPage,
            endCursor: data.user.repositories.pageInfo.endCursor,
        },
    };
}
