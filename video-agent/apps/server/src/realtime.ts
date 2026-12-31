import type { ServerResponse } from 'node:http';
import type { FastifyInstance } from 'fastify';

const HEARTBEAT_MS = 15_000;

type WsClient = {
  readyState: number;
  send: (data: string) => void;
};

const wsClients = new Set<WsClient>();
const sseClients = new Set<ServerResponse>();

export function broadcastEvent(payload: { type: string; [key: string]: unknown }): void {
  const wsData = JSON.stringify(payload);
  for (const client of wsClients) {
    if (client.readyState === 1) {
      try {
        client.send(wsData);
      } catch {
        // 客户端断开时忽略
      }
    }
  }
  const sseData = `event: ${payload.type}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(sseData);
    } catch {
      // 客户端断开时忽略
    }
  }
}

function testPayload(channel: 'websocket' | 'sse') {
  return {
    type: 'test',
    channel,
    message: channel === 'websocket' ? 'WebSocket 已连接：测试消息' : 'SSE 已连接：测试消息',
    time: new Date().toISOString(),
  };
}

function heartbeatPayload(channel: 'websocket' | 'sse') {
  return {
    type: 'heartbeat',
    channel,
    time: new Date().toISOString(),
  };
}

export function registerRealtime(app: FastifyInstance): void {
  app.get('/ws', { websocket: true }, (socket) => {
    const send = (payload: unknown) => {
      if (socket.readyState === 1) {
        socket.send(JSON.stringify(payload));
      }
    };

    wsClients.add(socket);
    send(testPayload('websocket'));
    const timer = setInterval(() => send(heartbeatPayload('websocket')), HEARTBEAT_MS);

    socket.on('message', (raw: { toString(): string }) => {
      if (raw.toString() === 'ping') {
        send({ type: 'pong', time: new Date().toISOString() });
      }
    });

    socket.on('close', () => {
      clearInterval(timer);
      wsClients.delete(socket);
    });
    socket.on('error', () => {
      clearInterval(timer);
      wsClients.delete(socket);
    });
  });

  app.get('/api/events', (request, reply) => {
    reply.hijack();

    const response = reply.raw;
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    response.write('retry: 3000\n\n');
    sseClients.add(response);

    const send = (event: string, payload: unknown) => {
      response.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    };

    send('test', testPayload('sse'));
    const timer = setInterval(() => send('heartbeat', heartbeatPayload('sse')), HEARTBEAT_MS);

    request.raw.on('close', () => {
      clearInterval(timer);
      sseClients.delete(response);
    });
  });
}
