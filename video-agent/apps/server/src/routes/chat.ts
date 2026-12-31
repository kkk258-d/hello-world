import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { db } from '../db';
import { ApiError } from '../errors';
import { generateAssistantReply, serializeMessage, type AssetRow, type MessageRow } from '../services/chat';

const MAX_CONTENT_LENGTH = 4000;

export function registerChatRoutes(app: FastifyInstance): void {
  app.get('/api/chat/messages', async () => {
    // 取最近 200 条，再按时间正序返回
    const rows = db
      .prepare('SELECT * FROM messages ORDER BY created_at DESC, rowid DESC LIMIT 200')
      .all() as unknown as MessageRow[];
    rows.reverse();
    return { messages: rows.map(serializeMessage) };
  });

  app.post('/api/chat/messages', async (request, reply) => {
    const body = (request.body ?? {}) as { content?: unknown };
    const content = typeof body.content === 'string' ? body.content.trim() : '';
    if (!content) {
      throw new ApiError(400, 'EMPTY_CONTENT', '消息内容不能为空');
    }
    if (content.length > MAX_CONTENT_LENGTH) {
      throw new ApiError(400, 'CONTENT_TOO_LONG', `消息内容不能超过 ${MAX_CONTENT_LENGTH} 字`);
    }

    // 当前阶段：把全部已上传素材的元数据交给智能体做分析
    const assets = db
      .prepare('SELECT * FROM assets ORDER BY created_at ASC, rowid ASC')
      .all() as unknown as AssetRow[];
    const assetIdsJson = JSON.stringify(assets.map((asset) => asset.id));

    const now = Date.now();
    const userRow: MessageRow = {
      id: randomUUID(),
      role: 'user',
      content,
      asset_ids: assetIdsJson,
      status: 'completed',
      error: null,
      created_at: now,
      updated_at: now,
    };
    const assistantRow: MessageRow = {
      id: randomUUID(),
      role: 'assistant',
      content: '',
      asset_ids: '[]',
      status: 'streaming',
      error: null,
      created_at: now + 1,
      updated_at: now + 1,
    };

    const insert = db.prepare(
      'INSERT INTO messages (id, role, content, asset_ids, status, error, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    try {
      insert.run(
        userRow.id,
        userRow.role,
        userRow.content,
        userRow.asset_ids,
        userRow.status,
        userRow.error,
        userRow.created_at,
        userRow.updated_at,
      );
      insert.run(
        assistantRow.id,
        assistantRow.role,
        assistantRow.content,
        assistantRow.asset_ids,
        assistantRow.status,
        assistantRow.error,
        assistantRow.created_at,
        assistantRow.updated_at,
      );
    } catch {
      throw new ApiError(500, 'DB_WRITE_FAILED', '保存消息失败，请稍后重试');
    }

    // 后台生成回复，通过 WebSocket / SSE 推送 chat.delta / chat.done / chat.error
    void generateAssistantReply({
      assistantId: assistantRow.id,
      userContent: content,
      assets,
    }).catch((error: unknown) => {
      app.log.error({ err: error, assistantId: assistantRow.id }, 'generateAssistantReply failed');
    });

    reply.code(202);
    return {
      userMessage: serializeMessage(userRow),
      assistantMessage: serializeMessage(assistantRow),
    };
  });
}
