import { App, type Octokit } from 'octokit';

let app: App | undefined;
const clients = new Map<string, { octokit: Octokit; createdAt: number }>();
/** Installation tokens last 1 hour; @octokit/auth-app caches and refreshes them. We only reuse the client. */
const CLIENT_TTL_MS = 50 * 60 * 1000;

function getApp(): App {
    if (app) return app;
    const appId = process.env.GITHUB_APP_ID;
    const privateKey = process.env.GITHUB_BOT_PRIVATE_KEY?.replace(/\\n/g, '\n');
    if (!appId || !privateKey) throw new Error('GITHUB_APP_ID and GITHUB_BOT_PRIVATE_KEY must be set');
    app = new App({ appId, privateKey });
    return app;
}

/** An Octokit authenticated as the app installation. Tokens are cached (one token per installation per ~hour). */
export async function getInstallationOctokit(installationId: string | number): Promise<Octokit> {
    const key = String(installationId);
    const cached = clients.get(key);
    if (cached && Date.now() - cached.createdAt < CLIENT_TTL_MS) return cached.octokit;
    const octokit = (await getApp().getInstallationOctokit(Number(installationId))) as unknown as Octokit;
    clients.set(key, { octokit, createdAt: Date.now() });
    return octokit;
}

/** The app's bot login (e.g. "reviewpilot[bot]"), used to find our own comments. */
let botLogin: string | undefined;
export async function getBotLogin(): Promise<string> {
    if (botLogin) return botLogin;
    const { data } = await getApp().octokit.rest.apps.getAuthenticated();
    botLogin = `${data?.slug ?? 'reviewpilot'}[bot]`;
    return botLogin;
}
