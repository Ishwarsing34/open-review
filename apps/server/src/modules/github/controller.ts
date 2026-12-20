import type { Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import type { AuthenticatedRequest } from '../../middleware/auth.js';
import { FailResponse, SuccessResponse } from '../../utils/response-helpers.js';
import { getConnectedRepositories, getGitHubStats, ReindexError, reindexRepository } from './service.js';

export async function getStats(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
        const userId = req.user?.id;

        if (!userId) {
            res.status(StatusCodes.UNAUTHORIZED).json(
                new FailResponse.Builder().withMessage('Unauthorized').withContent({ error: 'Unauthorized' }).build(),
            );
            return;
        }

        const stats = await getGitHubStats(userId);
        res.status(StatusCodes.OK).json(
            new SuccessResponse.Builder().withMessage('GitHub stats fetched successfully').withContent(stats).build(),
        );
    } catch (error) {
        if (error instanceof Error && error.message === 'GitHub account not connected') {
            res.status(StatusCodes.UNAUTHORIZED).json(
                new FailResponse.Builder()
                    .withMessage('GitHub account not connected')
                    .withContent({ error: 'GitHub account not connected' })
                    .build(),
            );
            return;
        }

        res.status(StatusCodes.INTERNAL_SERVER_ERROR).json(
            new FailResponse.Builder()
                .withMessage('Failed to fetch GitHub stats')
                .withContent({ error: error instanceof Error ? error.message : 'Unknown error' })
                .build(),
        );
    }
}

export async function getConnectedRepos(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
        const userId = req.user?.id;

        if (!userId) {
            res.status(StatusCodes.UNAUTHORIZED).json(
                new FailResponse.Builder().withMessage('Unauthorized').withContent({ error: 'Unauthorized' }).build(),
            );
            return;
        }

        const repositories = await getConnectedRepositories(userId);
        res.status(StatusCodes.OK).json(
            new SuccessResponse.Builder()
                .withMessage('Connected repositories fetched successfully')
                .withContent(repositories)
                .build(),
        );
    } catch (error) {
        res.status(StatusCodes.INTERNAL_SERVER_ERROR).json(
            new FailResponse.Builder()
                .withMessage('Failed to fetch connected repositories')
                .withContent({ error: error instanceof Error ? error.message : 'Unknown error' })
                .build(),
        );
    }
}

export async function reindexRepo(req: AuthenticatedRequest, res: Response): Promise<void> {
    const userId = req.user?.id;
    if (!userId) {
        res.status(StatusCodes.UNAUTHORIZED).json(
            new FailResponse.Builder().withMessage('Unauthorized').withContent({ error: 'Unauthorized' }).build(),
        );
        return;
    }
    try {
        const result = await reindexRepository(userId, (req.params as { id: string }).id);
        res.status(StatusCodes.ACCEPTED).json(
            new SuccessResponse.Builder().withMessage('Indexing queued').withContent(result).build(),
        );
    } catch (error) {
        const status = error instanceof ReindexError ? error.status : StatusCodes.INTERNAL_SERVER_ERROR;
        const message = error instanceof ReindexError ? error.message : 'Failed to queue indexing';
        res.status(status).json(
            new FailResponse.Builder().withMessage(message).withContent({ error: message }).build(),
        );
    }
}
