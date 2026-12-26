import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import { ZodError } from 'zod';
import { config } from './config.js';
import { isAppError } from './errors.js';
import { handleMcpRequest } from './mcp/server.js';
import { requireAuth } from './middleware/auth.js';
import { apiRouter } from './routes/api.js';

export function createApp() {
  const app = express();

  const allowedOrigins = config.corsOrigin
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  app.use(
    cors({
      origin: (origin, cb) => {
        if (!origin || allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
          cb(null, true);
        } else {
          cb(null, true);
        }
      },
      credentials: true,
      exposedHeaders: ['X-Conversation-Id', 'Mcp-Session-Id'],
    }),
  );

  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'twiggy-api', mcp: '/mcp' });
  });

  // Remote Streamable HTTP MCP Server (authenticated per user bearer token).
  app.all('/mcp', requireAuth, (req, res, next) => {
    void handleMcpRequest(req, res).catch(next);
  });

  // REST API routes.
  app.use('/api', apiRouter);

  // Error handler (never leaks secrets or stack traces in production).
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: 'Invalid request payload.',
        issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
      return;
    }

    if (isAppError(err)) {
      res.status(err.status).json({
        error: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
      });
      return;
    }

    console.error('Unhandled API error:', err);
    res.status(500).json({
      error: 'INTERNAL_ERROR',
      message: 'An unexpected server error occurred.',
    });
  });

  return app;
}
