import prisma from '@repo/db';
import { logger } from '@repo/logger';
import { ensureDefaultBranch, queueIndexing } from './indexing.js';
import type { HandlerResult, WebhookContext } from './types.js';

const ZERO_SHA = /^0{40}$/;

/**
 * Keeps the default branch's index fresh. Only the default branch is indexed: it is the codebase reviews take
 * context from, and indexing every feature branch would re-embed the whole repository per branch.
 * Deleted branches lose their record.
 */
export async function handlePush({ deliveryId, payload }: WebhookContext): Promise<HandlerResult> {
    const { repository, ref, before, after, installation } = payload;
    if (!ref?.startsWith('refs/heads/') || !repository?.id || !installation?.id) return 'ignored';
    const branchName: string = ref.slice('refs/heads/'.length);

    const repositoryRecord = await prisma.repository.findFirst({
        where: { OR: [{ githubId: String(repository.id) }, { fullName: repository.full_name }] },
        include: { branches: true },
    });
    if (!repositoryRecord) return 'ignored';
    const branch = repositoryRecord.branches.find((b) => b.name === branchName);

    if (payload.deleted || ZERO_SHA.test(after ?? '')) {
        if (branch && !branch.isDefault) await prisma.repositoryBranch.delete({ where: { id: branch.id } });
        logger.info({ deliveryId, branch: branchName }, 'Branch deleted');
        return 'processed';
    }
    if (before === after) return 'ignored';

    const defaultName: string = repository.default_branch || repositoryRecord.defaultBranch;
    if (branchName !== defaultName) return 'ignored';
    if (repositoryRecord.defaultBranch !== defaultName) {
        await prisma.repository.update({ where: { id: repositoryRecord.id }, data: { defaultBranch: defaultName } });
    }
    const defaultBranch = await ensureDefaultBranch(repositoryRecord.id, defaultName);
    const job = await queueIndexing(repositoryRecord, defaultBranch.id, String(installation.id), after);
    logger.info({ deliveryId, branch: branchName, jobId: job.id }, 'Indexing job queued');
    return 'queued';
}
