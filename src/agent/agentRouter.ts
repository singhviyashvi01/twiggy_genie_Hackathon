import { Router } from 'express';
import { AppError } from '../errors/AppError';
import { requireBearerAuth } from '../middleware/auth';
import { AgentService } from './agentService';
import { createLlmProvider, type LlmProvider } from './llmProvider';
import { z } from 'zod';
import { env } from '../config/env';
import { MYSTERY_MODES } from '../services/rouletteService';

const chatSchema = z.object({
  message: z.string().trim().min(1).max(4_000),
  conversationId: z.string().regex(/^conversation_[a-f0-9]{32}$/).optional(),
}).strict();

const conversationIdSchema = z.string().regex(/^conversation_[a-f0-9]{32}$/);
const mysterySchema = z.object({
  mode: z.enum(MYSTERY_MODES),
  conversationId: conversationIdSchema.optional(),
}).strict();

export function createAgentRouter(provider: LlmProvider = createLlmProvider()): Router {
  const router = Router();
  const agent = new AgentService(provider);
  router.use(requireBearerAuth);
  router.post('/chat', async (req, res, next) => {
    try {
      const input = chatSchema.parse(req.body);
      const token = req.header('authorization')!.replace(/^Bearer\s+/i, '');
      const host = req.get('host');
      if (!host && !env.PUBLIC_BASE_URL) throw new AppError(500, 'AgentConfigurationError', 'Agent MCP endpoint is unavailable');
      const requestBaseUrl = host ? `${req.secure ? 'https' : 'http'}://${host}` : undefined;
      const configuredBaseUrl = env.PUBLIC_BASE_URL?.replace(/\/+$/, '');
      // A local/test server commonly listens on an ephemeral port while the
      // developer's .env keeps PUBLIC_BASE_URL at localhost:3000. Calling the
      // configured port in that case silently routes MCP/profile updates to a
      // different process. Production still uses PUBLIC_BASE_URL; loopback
      // requests use the actual authenticated request host.
      const requestHost = host?.split(':')[0]?.replace(/^\[|\]$/g, '').toLowerCase();
      const configuredHost = configuredBaseUrl ? new URL(configuredBaseUrl).hostname.toLowerCase() : undefined;
      const useRequestBase = Boolean(requestBaseUrl && requestHost && ['localhost', '127.0.0.1', '::1'].includes(requestHost)
        && configuredHost && ['localhost', '127.0.0.1', '::1'].includes(configuredHost));
      const mcpUrl = `${(useRequestBase ? requestBaseUrl : configuredBaseUrl ?? requestBaseUrl)!}/mcp`;
      res.json(await agent.chat(req.user!, mcpUrl, token, input.message, input.conversationId));
    } catch (error) {
      next(error);
    }
  });
  router.post('/mystery-restaurant', async (req, res, next) => {
    try {
      const input = mysterySchema.parse(req.body);
      res.json(await agent.mysteryRestaurant(req.user!, input.mode, input.conversationId));
    } catch (error) {
      next(error);
    }
  });
  router.delete('/conversations/:conversationId', async (req, res, next) => {
    try {
      const conversationId = conversationIdSchema.parse(req.params.conversationId);
      agent.resetConversation(req.user!.id, conversationId);
      res.status(204).send();
    } catch (error) {
      next(error);
    }
  });
  return router;
}
