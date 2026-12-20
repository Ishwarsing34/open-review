import { type Router as ExpressRouter, Router } from 'express';
import { authMiddleware } from '../../middleware/auth.js';
import { createStreamTicketHandler } from './controller.js';

const router: ExpressRouter = Router();

router.post('/', authMiddleware, createStreamTicketHandler);

export default router;
