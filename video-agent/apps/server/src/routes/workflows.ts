import { createReadStream, statSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { ApiError } from '../errors';
import {
  approveWorkflow,
  getWorkflow,
  listWorkflows,
  startWorkflow,
  workflowArtifactPath,
  workflowVideoPath,
  type WorkflowDecision,
} from '../services/workflowService';
import type { WorkflowStyle } from '../services/workflowTypes';

const MAX_REQUIREMENT_LENGTH = 5000;

function parseStyle(value: unknown): WorkflowStyle | undefined {
  if (value === 'A' || value === 'B' || value === 'C') {
    return value;
  }
  return undefined;
}

export function registerWorkflowRoutes(app: FastifyInstance): void {
  app.get('/api/workflows', async (request) => {
    const query = (request.query ?? {}) as { limit?: unknown };
    const raw = typeof query.limit === 'string' ? Number(query.limit) : 20;
    const limit = Number.isFinite(raw) ? Math.floor(raw) : 20;
    return { workflows: listWorkflows(limit) };
  });

  app.get('/api/workflows/:id', async (request) => {
    const { id } = request.params as { id: string };
    const workflow = getWorkflow(id);
    if (!workflow) {
      throw new ApiError(404, 'WORKFLOW_NOT_FOUND', `工作流不存在：${id}`);
    }
    return { workflow };
  });

  app.post('/api/workflows', async (request, reply) => {
    const body = (request.body ?? {}) as { requirement?: unknown; style?: unknown };
    const requirement = typeof body.requirement === 'string' ? body.requirement.trim() : '';
    if (!requirement) {
      throw new ApiError(400, 'EMPTY_REQUIREMENT', '需求内容不能为空');
    }
    if (requirement.length > MAX_REQUIREMENT_LENGTH) {
      throw new ApiError(400, 'REQUIREMENT_TOO_LONG', `需求内容不能超过 ${MAX_REQUIREMENT_LENGTH} 字`);
    }
    if (body.style !== undefined && !parseStyle(body.style)) {
      throw new ApiError(400, 'INVALID_STYLE', '风格只能是 A、B、C');
    }
    const workflow = startWorkflow(requirement, parseStyle(body.style) ?? 'C');
    request.log.info({ workflowId: workflow.id }, 'workflow created');
    reply.code(201);
    return { workflow };
  });

  app.post('/api/workflows/:id/approve', async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as { gate?: unknown; allow?: unknown; style?: unknown; reason?: unknown };
    if (body.gate !== 'storyboard' && body.gate !== 'video') {
      throw new ApiError(400, 'INVALID_GATE', 'gate 只能是 storyboard 或 video');
    }
    if (typeof body.allow !== 'boolean') {
      throw new ApiError(400, 'INVALID_ALLOW', 'allow 必须是布尔值');
    }
    if (body.style !== undefined && !parseStyle(body.style)) {
      throw new ApiError(400, 'INVALID_STYLE', '风格只能是 A、B、C');
    }
    if (body.reason !== undefined && (typeof body.reason !== 'string' || body.reason.length > 500)) {
      throw new ApiError(400, 'INVALID_REASON', '拒绝原因必须是 500 字以内的文本');
    }
    const decision: WorkflowDecision = {
      gate: body.gate,
      allow: body.allow,
      style: parseStyle(body.style),
      reason: typeof body.reason === 'string' ? body.reason : undefined,
    };
    const workflow = approveWorkflow(id, decision);
    request.log.info({ workflowId: id, gate: decision.gate, allow: decision.allow }, 'workflow approval handled');
    reply.code(202);
    return { workflow };
  });

  app.get('/api/workflows/:id/artifacts/:file', async (request, reply) => {
    const { id, file } = request.params as { id: string; file: string };
    const artifact = workflowArtifactPath(id, file);
    if (!artifact) {
      throw new ApiError(404, 'ARTIFACT_NOT_FOUND', `工作流产物不存在：${file}`);
    }
    reply.header('Cache-Control', 'no-store');
    reply.type(artifact.mime);
    return reply.send(createReadStream(artifact.filePath));
  });

  app.get('/api/workflows/:id/video', async (request, reply) => {
    const { id } = request.params as { id: string };
    const filePath = workflowVideoPath(id);
    if (!filePath) {
      throw new ApiError(404, 'VIDEO_NOT_READY', '成片尚未生成');
    }
    const stat = statSync(filePath);
    const rangeHeader = request.headers.range;
    reply.header('Content-Type', 'video/mp4');
    reply.header('Accept-Ranges', 'bytes');
    reply.header('Cache-Control', 'no-store');
    if (rangeHeader) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
      if (match) {
        const start = match[1] ? Number(match[1]) : 0;
        const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
        if (Number.isFinite(start) && Number.isFinite(end) && start <= end && start < stat.size) {
          reply.code(206);
          reply.header('Content-Range', `bytes ${start}-${end}/${stat.size}`);
          reply.header('Content-Length', String(end - start + 1));
          return reply.send(createReadStream(filePath, { start, end }));
        }
        reply.code(416);
        reply.header('Content-Range', `bytes */${stat.size}`);
        return reply.send();
      }
    }
    reply.header('Content-Length', String(stat.size));
    return reply.send(createReadStream(filePath));
  });
}
