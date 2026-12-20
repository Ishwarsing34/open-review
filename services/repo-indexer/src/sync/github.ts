import prisma from '@repo/db';
import { logger } from '@repo/logger';
import { App, Octokit } from 'octokit';
import type { TreeFile } from './plan.js';

let app: App | undefined;
const getApp = () => {
    if (app) return app;
    const appId = process.env.GITHUB_APP_ID;
    const privateKey = process.env.GITHUB_BOT_PRIVATE_KEY?.replace(/\\n/g, '\n');
    if (!appId || !privateKey) throw new Error('GITHUB_APP_ID and GITHUB_BOT_PRIVATE_KEY must be set');
    app = new App({ appId, privateKey });
    return app;
};

/**
 * Authenticates as the GitHub App installation (tokens cached by @octokit/auth-app). Falls back to the
 * repository owner's OAuth token for jobs queued before installation ids were passed correctly.
 */
export async function getOctokit(installationId: string, repoId: string): Promise<Octokit> {
    try {
        return (await getApp().getInstallationOctokit(Number(installationId))) as unknown as Octokit;
    } catch (error) {
        const repo = await prisma.repository.findUnique({ where: { id: repoId }, select: { userId: true } });
        const account = repo
            ? await prisma.account.findFirst({ where: { userId: repo.userId, providerId: 'github' } })
            : null;
        if (!account?.accessToken) throw error;
        logger.warn({ repoId }, 'Installation auth failed; using the owner OAuth token');
        return new Octokit({ auth: account.accessToken });
    }
}

export interface BranchTree {
    commitSha: string;
    files: TreeFile[];
    truncated: boolean;
}

/** The whole branch in two API calls: branch head, then the recursive tree. */
export async function fetchTree(octokit: Octokit, owner: string, repo: string, branch: string): Promise<BranchTree> {
    const { data: b } = await octokit.rest.repos.getBranch({ owner, repo, branch });
    const { data: tree } = await octokit.rest.git.getTree({ owner, repo, tree_sha: b.commit.sha, recursive: 'true' });
    const files = tree.tree
        // blobs only: no directories, submodules (160000) or symlinks (120000)
        .filter((e) => e.type === 'blob' && e.path && e.sha && e.mode !== '120000')
        .map((e) => ({
            path: e.path as string,
            sha: e.sha as string,
            ...(e.size !== undefined ? { size: e.size } : {}),
        }));
    if (tree.truncated)
        logger.warn({ owner, repo, branch, files: files.length }, 'Tree truncated by GitHub; indexing a partial tree');
    return { commitSha: b.commit.sha, files, truncated: Boolean(tree.truncated) };
}

/** Blob content by SHA (content-addressed: always the version listed in the tree). */
export async function fetchBlob(octokit: Octokit, owner: string, repo: string, sha: string): Promise<string> {
    const { data } = await octokit.rest.git.getBlob({ owner, repo, file_sha: sha });
    return data.encoding === 'base64' ? Buffer.from(data.content, 'base64').toString('utf8') : data.content;
}
