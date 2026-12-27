import { Router } from 'express';
import { AppError } from '../errors/AppError';
import { requireBearerAuth } from '../middleware/auth';
import { AgentService } from './agentService';
import { createLlmProvider, type LlmProvider } from './llmProvider';
import { z } from 'zod';
import { env } from '../config/env';

const chatSchema = z.object({
  message: z.string().trim().min(1).max(4_000),
  conversationId: z.string().regex(/^conversation_[a-f0-9]{32}$/).optional(),
}).strict();

const conversationIdSchema = z.string().regex(/^conversation_[a-f0-9]{32}$/);

export function createAgentRouter(provider: LlmProvider = createLlmProvider()): Router {
  const router = Router();
  const agent = new AgentService(provider);
  router.use(requireBearerAuth);
  router.post('/chat', async (req, res, next) => {
    try {
      const input = chatSchema.parse(req.body);
      const token = req.header('authorization')!.replace(/^Bearer\s+/i, '');
      const baseUrl = env.PUBLIC_BASE_URL?.replace(/\/+$/, '');
      const host = req.get('host');
      if (!baseUrl && !host) throw new AppError(500, 'AgentConfigurationError', 'Agent MCP endpoint is unavailable');
      const mcpUrl = baseUrl
        ? `${baseUrl}/mcp`
        : `${req.secure ? 'https' : 'http'}://${host}/mcp`;
      res.json(await agent.chat(req.user!, mcpUrl, token, input.message, input.conversationId));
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
