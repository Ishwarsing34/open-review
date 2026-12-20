import prisma from '@repo/db';
import { addJob, type IndexJobData, QUEUES } from '@repo/queue';
import { repoIndexQueue } from '../queues.js';

interface RepoRecord {
    id: string;
    owner: string;
    name: string;
}

/**
 * Creates a RepoIndexingJob row and queues a sync of the branch. `installationId` is GitHub's numeric id.
 * The worker always syncs the branch head, so queuing twice is harmless (the second run finds nothing changed).
 */
export async function queueIndexing(
    repository: RepoRecord,
    branchId: string,
    installationId: string,
    headCommitSha?: string,
) {
    const indexingJob = await prisma.repoIndexingJob.create({
        data: { repositoryId: repository.id, branchId, commitSha: headCommitSha ?? '', status: 'pending' },
    });
    const data: IndexJobData = {
        kind: 'sync',
        repoId: repository.id,
        branchId,
        jobId: indexingJob.id,
        owner: repository.owner,
        repo: repository.name,
        installationId,
        ...(headCommitSha ? { headCommitSha } : {}),
    };
    await addJob(repoIndexQueue, QUEUES.index, data);
    return indexingJob;
}

/** Queues deletion of a repository's vectors. Call before deleting its rows. */
export async function queuePurge(repoIds: string[]) {
    for (const repoId of repoIds) {
        const data: IndexJobData = { kind: 'purge', repoId };
        await addJob(repoIndexQueue, QUEUES.index, data, { jobId: `purge-${repoId}-${Date.now()}` });
    }
}

/** The default branch row of a repository (created if missing). Only the default branch is indexed. */
export async function ensureDefaultBranch(repositoryId: string, name: string) {
    await prisma.repositoryBranch.updateMany({
        where: { repositoryId, isDefault: true, name: { not: name } },
        data: { isDefault: false },
    });
    return prisma.repositoryBranch.upsert({
        where: { repositoryId_name: { repositoryId, name } },
        update: { isDefault: true },
        create: { repositoryId, name, latestCommitSha: '', isDefault: true },
    });
}
