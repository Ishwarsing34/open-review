import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { ExpressAdapter } from '@bull-board/express';
import type { Express } from 'express';
import { repoIndexQueue, reviewQueue } from '../modules/webhook/queues.js';

/** Queue inspector at /admin/queues. Unauthenticated, so development only. */
export function mountBullBoard(app: Express) {
    if (process.env.NODE_ENV === 'production') return;
    const serverAdapter = new ExpressAdapter();
    serverAdapter.setBasePath('/admin/queues');
    createBullBoard({
        queues: [new BullMQAdapter(reviewQueue), new BullMQAdapter(repoIndexQueue)],
        serverAdapter,
    });
    app.use('/admin/queues', serverAdapter.getRouter());
}
