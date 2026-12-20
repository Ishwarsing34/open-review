// Signs a webhook fixture with GITHUB_BOT_WEBHOOK_SECRET and POSTs it to the local server,
// so the full pipeline can be exercised without opening real pull requests.
//
//   pnpm replay pull_request.opened            # fixtures/webhooks/pull_request.opened.json
//   pnpm replay pull_request.opened --times 5  # same delivery id 5 times (dedupe test)
//   pnpm replay path/to/payload.json --url http://localhost:5001/api/webhooks/github
import { createHmac, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function readEnvSecret() {
    if (process.env.GITHUB_BOT_WEBHOOK_SECRET) return process.env.GITHUB_BOT_WEBHOOK_SECRET;
    const envFile = join(root, '.env');
    if (!existsSync(envFile)) return undefined;
    const line = readFileSync(envFile, 'utf8')
        .split(/\r?\n/)
        .find((l) => l.startsWith('GITHUB_BOT_WEBHOOK_SECRET='));
    return line?.slice('GITHUB_BOT_WEBHOOK_SECRET='.length).replace(/^["']|["']$/g, '');
}

const args = process.argv.slice(2);
const target = args.find((a) => !a.startsWith('--'));
const flag = (name, fallback) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : fallback;
};

if (!target) {
    console.error('Usage: pnpm replay <fixture-name|path> [--times N] [--url URL] [--event EVENT]');
    process.exit(1);
}

const file = existsSync(target) ? target : join(root, 'fixtures', 'webhooks', `${target.replace(/\.json$/, '')}.json`);
if (!existsSync(file)) {
    console.error(`Fixture not found: ${file}`);
    process.exit(1);
}

const secret = readEnvSecret();
if (!secret) {
    console.error('GITHUB_BOT_WEBHOOK_SECRET is not set (env or root .env).');
    process.exit(1);
}

// Fixture names look like "<event>.<action>[.variant].json".
const event = flag('event', basename(file).split('.')[0]);
const url = flag('url', 'http://localhost:5001/api/webhooks/github');
const times = Number(flag('times', '1'));
const deliveryId = flag('delivery', randomUUID());

const body = readFileSync(file);
const signature = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

for (let i = 0; i < times; i++) {
    const res = await fetch(url, {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            'x-github-event': event,
            'x-github-delivery': deliveryId,
            'x-hub-signature-256': signature,
            'user-agent': 'GitHub-Hookshot/replay',
        },
        body,
    });
    console.log(`[${i + 1}/${times}] ${event} ${deliveryId} -> ${res.status} ${await res.text()}`);
}
