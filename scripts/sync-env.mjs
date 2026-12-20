// Copies the root .env into every app/service folder, since each one loads
// `.env` from its own working directory (dotenv/config, Next.js, Prisma).
import { copyFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, '.env');

const targets = [
    'apps/web',
    'apps/server',
    'packages/db',
    'services/pr-processor',
    'services/repo-indexer',
    'services/ai-review-worker',
    'services/streaming-service',
];

if (!existsSync(source)) {
    console.error('[env:sync] No .env at the repo root. Create it first (see README "Run locally").');
    process.exit(1);
}

for (const dir of targets) {
    copyFileSync(source, join(root, dir, '.env'));
}
console.log(`[env:sync] Copied .env into ${targets.length} folders.`);
