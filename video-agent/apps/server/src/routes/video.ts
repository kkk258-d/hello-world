import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { config } from '../config';
import { db } from '../db';
import { ApiError } from '../errors';
import { videoConfigSummary } from '../services/bailianVideo';
import { generateStoryboardContent, serializeStoryboard, type StoryboardRow } from '../services/storyboard';
import {
  confirmStoryboard,
  listVideoTasks,
  retryVideoTask,
  serializeVideoTask,
  type VideoTaskRow,
} from '../services/videoTasks';

const MAX_REQUIREMENT_LENGTH = 2000;

function latestStoryboardRow(): StoryboardRow | undefined {
  return db
    .prepare('SELECT * FROM storyboards ORDER BY created_at DESC, rowid DESC LIMIT 1')
    .get() as StoryboardRow | undefined;
}

export function registerVideoRoutes(app: FastifyInstance): void {
  app.get('/api/video/config', async () => ({
    ...videoConfigSummary(),
    pollIntervalMs: config.video.pollIntervalMs,
    queueTimeoutMs: config.video.queueTimeoutMs,
    pollTimeoutMs: config.video.pollTimeoutMs,
    limits: {
      maxShots: config.video.maxShots,
      promptMaxLength: 1500,
      negativePromptMaxLength: 500,
      durationMin: 2,
      durationMax: 15,
      aspectRatios: ['16:9', '9:16', '1:1'],
    },
  }));

  app.post('/api/storyboards/generate', async (request, reply) => {
    const body = (request.body ?? {}) as { requirement?: unknown };
    const requirement = typeof body.requirement === 'string' ? body.requirement.trim() : '';
    if (!requirement) {
      throw new ApiError(400, 'EMPTY_REQUIREMENT', '请填写视频创作需求');
    }
    if (requirement.length > MAX_REQUIREMENT_LENGTH) {
      throw new ApiError(400, 'REQUIREMENT_TOO_LONG', `视频创作需求不能超过 ${MAX_REQUIREMENT_LENGTH} 字`);
    }

    let generated: Awaited<ReturnType<typeof generateStoryboardContent>>;
    try {
      generated = await generateStoryboardContent(requirement);
    } catch (error) {
      const detail = error instanceof Error ? error.message : '文本模型调用失败';
      throw new ApiError(502, 'STORYBOARD_GENERATION_FAILED', `生成脚本与分镜失败：${detail}`);
    }

    const now = Date.now();
    const row: StoryboardRow = {
      id: randomUUID(),
      requirement,
      title: generated.title,
      script: generated.script,
      shots_json: JSON.stringify(generated.shots),
      source: generated.source,
      model: generated.model,
      status: 'draft',
      created_at: now,
      updated_at: now,
    };
    try {
      db.prepare(
        `INSERT INTO storyboards (id, requirement, title, script, shots_json, source, model, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        row.id,
        row.requirement,
        row.title,
        row.script,
        row.shots_json,
        row.source,
        row.model,
        row.status,
        row.created_at,
        row.updated_at,
      );
    } catch {
      throw new ApiError(500, 'DB_WRITE_FAILED', '保存分镜方案失败，请稍后重试');
    }

    reply.code(201);
    return { storyboard: serializeStoryboard(row) };
  });

  app.get('/api/storyboards/latest', async () => {
    const row = latestStoryboardRow();
    return { storyboard: row ? serializeStoryboard(row) : null };
  });

  app.post('/api/storyboards/:id/confirm', async (request, reply) => {
    const params = request.params as { id: string };
    const body = (request.body ?? {}) as { shotIds?: unknown; shots?: unknown };
    const result = confirmStoryboard({
      storyboardId: params.id,
      shotIds: body.shotIds,
      shotEdits: body.shots,
    });
    reply.code(result.alreadyConfirmed ? 200 : 202);
    return {
      storyboard: result.storyboard,
      tasks: result.tasks,
      alreadyConfirmed: result.alreadyConfirmed,
    };
  });

  app.get('/api/video-tasks', async (request) => {
    const query = request.query as { storyboardId?: unknown; limit?: unknown };
    const storyboardId = typeof query.storyboardId === 'string' && query.storyboardId.trim() ? query.storyboardId.trim() : undefined;
    const limitRaw = typeof query.limit === 'string' ? Number(query.limit) : undefined;
    const limit = typeof limitRaw === 'number' && Number.isFinite(limitRaw) ? limitRaw : undefined;
    return { tasks: listVideoTasks({ storyboardId, limit }) };
  });

  app.get('/api/video-tasks/:id', async (request) => {
    const params = request.params as { id: string };
    const row = db.prepare('SELECT * FROM video_tasks WHERE id = ?').get(params.id) as VideoTaskRow | undefined;
    if (!row) {
      throw new ApiError(404, 'TASK_NOT_FOUND', '视频任务不存在');
    }
    return { task: serializeVideoTask(row) };
  });

  app.post('/api/video-tasks/:id/retry', async (request, reply) => {
    const params = request.params as { id: string };
    const body = (request.body ?? {}) as { confirmDuplicateRisk?: unknown };
    const result = await retryVideoTask(params.id, {
      confirmDuplicateRisk: body.confirmDuplicateRisk === true,
    });
    reply.code(202);
    return { task: result.task, action: result.action };
  });
}
