import prisma from '@repo/db';
import { logger } from '@repo/logger';
import { ensureDefaultBranch, queueIndexing, queuePurge } from './indexing.js';
import type { HandlerResult, WebhookContext } from './types.js';

async function upsertRepositories(repos: any[], installationRecordId: string, userId: string, installationId: string) {
    for (const repo of repos) {
        const owner = repo.full_name.split('/')[0];
        const repository = await prisma.repository.upsert({
            where: { githubId: String(repo.id) },
            update: {
                name: repo.name,
                fullName: repo.full_name,
                owner,
                isPrivate: repo.private,
                installationId: installationRecordId,
                userId,
            },
            create: {
                githubId: String(repo.id),
                name: repo.name,
                fullName: repo.full_name,
                owner,
                url: `https://github.com/${repo.full_name}`,
                isPrivate: repo.private,
                installationId: installationRecordId,
                userId,
            },
        });

        const branch = await ensureDefaultBranch(
            repository.id,
            repo.default_branch || repository.defaultBranch || 'main',
        );

        const latest = await prisma.repoIndexingJob.findFirst({
            where: { branchId: branch.id },
            orderBy: { createdAt: 'desc' },
        });
        if (!latest || latest.status !== 'processing') await queueIndexing(repository, branch.id, installationId);
    }
}

export async function handleInstallation({ deliveryId, payload }: WebhookContext): Promise<HandlerResult> {
    const { action, installation } = payload;
    const installationId = String(installation.id);

    if (action === 'created') {
        const account = await prisma.account.findFirst({
            where: { providerId: 'github', accountId: String(installation.account.id) },
        });
        if (!account) {
            logger.warn({ deliveryId, githubAccountId: installation.account.id }, 'No matching user for installation');
            return 'ignored';
        }
        const record = await prisma.installation.upsert({
            where: { installationId },
            create: {
                installationId,
                accountLogin: installation.account.login,
                accountType: installation.account.type,
                userId: account.userId,
            },
            update: { suspended: false },
        });
        const repositories: any[] = payload.repositories ?? [];
        if (repositories.length) await upsertRepositories(repositories, record.id, account.userId, installationId);
        logger.info({ deliveryId, installationId, repositories: repositories.length }, 'Installation created');
        return 'processed';
    }

    if (action === 'suspend' || action === 'unsuspend') {
        await prisma.installation.updateMany({ where: { installationId }, data: { suspended: action === 'suspend' } });
        logger.info({ deliveryId, installationId, action }, 'Installation suspension changed');
        return 'processed';
    }

    if (action === 'deleted') {
        const record = await prisma.installation.findUnique({
            where: { installationId },
            include: { repositories: { select: { id: true } } },
        });
        if (record) await queuePurge(record.repositories.map((r) => r.id));
        await prisma.installation.deleteMany({ where: { installationId } });
        logger.info({ deliveryId, installationId }, 'Installation deleted');
        return 'processed';
    }
    return 'ignored';
}

export async function handleInstallationRepositories({ deliveryId, payload }: WebhookContext): Promise<HandlerResult> {
    const { installation, repositories_added, repositories_removed } = payload;
    const installationId = String(installation.id);
    const record = await prisma.installation.findUnique({ where: { installationId } });
    if (!record) {
        logger.warn({ deliveryId, installationId }, 'Installation not found; skipping repository sync');
        return 'ignored';
    }
    if (repositories_added?.length) {
        await upsertRepositories(repositories_added, record.id, record.userId, installationId);
    }
    if (repositories_removed?.length) {
        const removed = await prisma.repository.findMany({
            where: {
                githubId: { in: repositories_removed.map((r: any) => String(r.id)) },
                installationId: record.id,
            },
            select: { id: true },
        });
        await queuePurge(removed.map((r) => r.id));
        await prisma.repository.deleteMany({
            where: {
                githubId: { in: repositories_removed.map((r: any) => String(r.id)) },
                installationId: record.id,
            },
        });
    }
    logger.info(
        {
            deliveryId,
            installationId,
            added: repositories_added?.length ?? 0,
            removed: repositories_removed?.length ?? 0,
        },
        'Installation repositories synced',
    );
    return 'processed';
}
