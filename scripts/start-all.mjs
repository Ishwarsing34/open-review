// Runs every backend process in one container, for hosts that give you a single service and a
// single public port (for example Render's free tier). Used by Dockerfile.render.
//
//   API server          -> 127.0.0.1:5001
//   streaming service   -> 127.0.0.1:5002
//   review worker, repo indexer (no ports)
//   public proxy        -> $PORT: /stream/* goes to the streaming service, everything else to the API
//
// If any process exits, the container exits too, so the host restarts everything cleanly.
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';

const ROOT = process.env.APP_ROOT ?? '/app';
const PUBLIC_PORT = Number(process.env.PORT ?? 10000);
const API_PORT = 5001;
const STREAM_PORT = 5002;
const HEAP_MB = Number(process.env.SERVICE_HEAP_MB ?? 96);

const processes = [
    { name: 'server', dir: 'apps/server', env: { PORT: String(API_PORT) } },
    { name: 'streaming', dir: 'services/streaming-service', env: { STREAMING_PORT: String(STREAM_PORT) } },
    { name: 'review-worker', dir: 'services/review-worker', env: {} },
    { name: 'repo-indexer', dir: 'services/repo-indexer', env: {} },
];

const children = [];
let shuttingDown = false;

function shutdown(code) {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const child of children) child.kill('SIGTERM');
    setTimeout(() => process.exit(code), 10_000).unref();
}

// DISABLED_SERVICES=repo-indexer skips a process (e.g. to fit a 512 MB instance; reviews then run without codebase context).
const disabled = new Set(
    (process.env.DISABLED_SERVICES ?? '')
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean),
);

for (const p of processes.filter((x) => !disabled.has(x.name))) {
    const cwd = path.join(ROOT, p.dir);
    // node --import tsx rather than the tsx launcher: the launcher adds a wrapper process per service.
    // --max-old-space-size keeps each heap small enough that all four fit in 512 MB.
    const child = spawn(process.execPath, [`--max-old-space-size=${HEAP_MB}`, '--import', 'tsx', 'src/index.ts'], {
        cwd,
        env: { ...process.env, ...p.env },
        stdio: 'inherit',
    });
    child.on('exit', (code, signal) => {
        console.error(`[start-all] ${p.name} exited (code ${code}, signal ${signal})`);
        shutdown(code ?? 1);
    });
    children.push(child);
}

const proxy = http.createServer((req, res) => {
    const target = req.url?.startsWith('/stream/') ? STREAM_PORT : API_PORT;
    const upstream = http.request(
        { host: '127.0.0.1', port: target, method: req.method, path: req.url, headers: req.headers },
        (upstreamRes) => {
            res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
            upstreamRes.pipe(res);
        },
    );
    upstream.on('error', () => {
        if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
        res.end('Upstream not ready');
    });
    // The browser went away (e.g. closed an SSE stream): stop the upstream request too.
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
});
// SSE connections stay open; don't let Node time them out.
proxy.requestTimeout = 0;
proxy.headersTimeout = 60_000;
proxy.listen(PUBLIC_PORT, () => console.log(`[start-all] proxy listening on ${PUBLIC_PORT}`));

process.on('SIGTERM', () => shutdown(0));
process.on('SIGINT', () => shutdown(0));
