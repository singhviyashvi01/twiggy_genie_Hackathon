import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { authenticateBearerHeader } from '../middleware/auth';
import { createMcpServer } from './mcpServer';
import { verifyPreferenceOverrideToken } from './preferenceOverride';

interface McpSession {
  userId: string;
  transport: StreamableHTTPServerTransport;
}

export function createMcpRouter(): Router {
  const sessions = new Map<string, McpSession>();
  const router = Router();

  router.all('/', async (req: Request, res: Response) => {
    const user = await authenticateBearerHeader(req.header('authorization'));
    if (!user) {
      res.status(401).json({ error: 'Unauthorized', message: 'A valid bearer token is required' });
      return;
    }
    const sessionId = req.header('mcp-session-id');
    let session = sessionId ? sessions.get(sessionId) : undefined;

    if (session && session.userId !== user.id) {
      res.status(403).json({ error: 'Forbidden', message: 'MCP session belongs to another user' });
      return;
    }
    if (!session && sessionId) {
      res.status(404).json({ error: 'NotFound', message: 'MCP session not found' });
      return;
    }
    if (!session) {
      if (req.method !== 'POST' || !isInitializeRequest(req.body)) {
        res.status(400).json({ error: 'BadRequest', message: 'An MCP initialize request is required' });
        return;
      }
      let transport!: StreamableHTTPServerTransport;
      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => crypto.randomUUID(),
        enableJsonResponse: true,
        onsessioninitialized: (id) => { sessions.set(id, { userId: user.id, transport }); },
        onsessionclosed: (id) => { sessions.delete(id); },
      });
      session = { userId: user.id, transport };
      transport.onclose = () => {
        if (transport.sessionId) sessions.delete(transport.sessionId);
      };
      const overrideHeader = req.header('x-twiggy-preference-override');
      const preferenceOverride = verifyPreferenceOverrideToken(overrideHeader, user.id);
      if (overrideHeader && !preferenceOverride) {
        res.status(403).json({ error: 'Forbidden', message: 'Invalid or expired preference override' });
        return;
      }
      const server = createMcpServer(user, preferenceOverride ?? undefined);
      await server.connect(transport);
    }

    try {
      await session.transport.handleRequest(req, res, req.body);
    } catch {
      if (!res.headersSent) res.status(500).json({ error: 'InternalError', message: 'MCP request failed' });
    }
  });
  return router;
}
