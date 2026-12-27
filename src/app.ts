import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { env } from './config/env';
import { authRouter } from './routes/authRoutes';
import { profileRouter } from './routes/profileRoutes';
import { evalRouter } from './routes/evalRoutes';
import { catalogRouter } from './routes/catalogRoutes';
import { cartRouter } from './routes/cartRoutes';
import { orderRouter } from './routes/orderRoutes';
import { errorHandler, notFound } from './middleware/errors';
import { createMcpRouter } from './mcp/mcpRouter';
import { createAgentRouter } from './agent/agentRouter';
import { groupOrderRouter } from './routes/groupOrderRoutes';
import type { LlmProvider } from './agent/llmProvider';

export function createApp(options: { agentProvider?: LlmProvider } = {}) {
  const app = express();
  app.disable('x-powered-by');
  // Render terminates TLS at its proxy. Trust the first proxy hop so
  // req.secure remains correct for local fallback URL construction.
  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(cors({ origin: env.CORS_ORIGIN === '*' ? true : env.CORS_ORIGIN, credentials: false }));
  app.use(express.json({ limit: '32kb' }));
  app.use(express.urlencoded({ extended: false, limit: '16kb' }));

  app.get('/health', (_req, res) => res.json({ ok: true }));
  app.use('/api/auth', authRouter);
  app.use('/api/profile', profileRouter);
  app.use('/api/eval', evalRouter);
  app.use('/api', catalogRouter);
  app.use('/api/cart', cartRouter);
  app.use('/api/group-orders', groupOrderRouter);
  app.use('/api/orders', orderRouter);
  app.use('/mcp', createMcpRouter());
  app.use('/api/agent', createAgentRouter(options.agentProvider));
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
