import type { FastifyInstance } from 'fastify';
import { config } from '../config';
import { checkDb } from '../db';

export function registerTestRoutes(app: FastifyInstance): void {
  app.get('/api/health', async () => ({
    status: 'ok',
    service: 'video-agent-server',
    time: new Date().toISOString(),
    uptimeSec: Math.round(process.uptime()),
    db: checkDb(),
    bailianKeyConfigured: config.bailianKeyConfigured,
  }));

  app.get('/api/test/ping', async (request) => {
    const query = request.query as { name?: unknown };
    const name = typeof query.name === 'string' && query.name.trim() ? query.name.trim() : 'world';

    return {
      ok: true,
      message: `pong, ${name}`,
      time: new Date().toISOString(),
      db: checkDb(),
      bailianKeyConfigured: config.bailianKeyConfigured,
    };
  });
}
