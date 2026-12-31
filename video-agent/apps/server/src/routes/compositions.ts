import { createReadStream, existsSync, statSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { config } from '../config';
import { ApiError } from '../errors';
import {
  createComposition,
  getCompositionRow,
  listCompositions,
  resolveCompositionOutput,
  retryComposition,
  serializeComposition,
  type CompositionRow,
} from '../services/composition';
import { getFfmpegAvailability } from '../services/ffmpeg';

function requireSucceededOutput(id: string): { row: CompositionRow; filePath: string; size: number } {
  const row = getCompositionRow(id);
  if (!row) {
    throw new ApiError(404, 'COMPOSITION_NOT_FOUND', '合成任务不存在');
  }
  if (row.status !== 'succeeded') {
    throw new ApiError(409, 'COMPOSITION_NOT_READY', '合成尚未完成，暂无可预览的文件');
  }
  const filePath = resolveCompositionOutput(row);
  if (!filePath || !existsSync(filePath)) {
    throw new ApiError(404, 'OUTPUT_FILE_MISSING', '合成结果文件不存在，请点击重新合成');
  }
  const info = statSync(filePath);
  if (!info.isFile() || info.size === 0) {
    throw new ApiError(404, 'OUTPUT_FILE_MISSING', '合成结果文件为空，请点击重新合成');
  }
  return { row, filePath, size: info.size };
}

function parseRange(header: string, size: number): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) {
    return null;
  }
  const startRaw = match[1];
  const endRaw = match[2];
  if (!startRaw && !endRaw) {
    return null;
  }
  let start: number;
  let end: number;
  if (!startRaw) {
    const suffixLength = Number(endRaw);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
      return null;
    }
    start = Math.max(0, size - suffixLength);
    end = size - 1;
  } else {
    start = Number(startRaw);
    end = endRaw ? Number(endRaw) : size - 1;
  }
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= size || end < start) {
    return null;
  }
  return { start, end: Math.min(end, size - 1) };
}

function downloadFilename(row: CompositionRow): string {
  const base =
    row.storyboard_title
      .replace(/[\\/:*?"<>|\r\n]+/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 40) || 'final-video';
  return `${base}-${row.id.slice(0, 8)}.mp4`;
}

export function registerCompositionRoutes(app: FastifyInstance): void {
  app.get('/api/compositions/meta', async () => {
    const availability = await getFfmpegAvailability();
    return {
      ffmpegAvailable: availability.available,
      ffmpegVersion: availability.version,
      ffprobeAvailable: availability.ffprobeAvailable,
      ffprobeVersion: availability.ffprobeVersion,
      ffmpegPath: config.ffmpeg.path,
      ffprobePath: config.ffmpeg.ffprobePath,
      subtitleFont: config.ffmpeg.subtitleFont,
      timeoutMs: config.ffmpeg.timeoutMs,
      limits: {
        aspectRatios: ['16:9', '9:16', '1:1'],
        transitions: ['fade', 'none'],
        resolutions: {
          '16:9': '1280×720',
          '9:16': '720×1280',
          '1:1': '960×960',
        },
      },
    };
  });

  app.post('/api/storyboards/:id/compositions', async (request, reply) => {
    const params = request.params as { id: string };
    const body = (request.body ?? {}) as Record<string, unknown>;
    const composition = createComposition(params.id, body);
    reply.code(202);
    return { composition };
  });

  app.get('/api/compositions', async (request) => {
    const query = request.query as { storyboardId?: unknown; limit?: unknown };
    const storyboardId =
      typeof query.storyboardId === 'string' && query.storyboardId.trim() ? query.storyboardId.trim() : undefined;
    const limitRaw = typeof query.limit === 'string' ? Number(query.limit) : undefined;
    const limit = typeof limitRaw === 'number' && Number.isFinite(limitRaw) ? limitRaw : undefined;
    return { compositions: listCompositions({ storyboardId, limit }) };
  });

  app.get('/api/compositions/:id', async (request) => {
    const params = request.params as { id: string };
    const row = getCompositionRow(params.id);
    if (!row) {
      throw new ApiError(404, 'COMPOSITION_NOT_FOUND', '合成任务不存在');
    }
    return { composition: serializeComposition(row) };
  });

  app.post('/api/compositions/:id/retry', async (request, reply) => {
    const params = request.params as { id: string };
    const composition = retryComposition(params.id);
    reply.code(202);
    return { composition };
  });

  app.get('/api/compositions/:id/file', async (request, reply) => {
    const params = request.params as { id: string };
    const { filePath, size } = requireSucceededOutput(params.id);
    reply.header('Content-Type', 'video/mp4');
    reply.header('Accept-Ranges', 'bytes');
    reply.header('Cache-Control', 'private, max-age=3600');

    const rangeHeader = request.headers.range;
    if (typeof rangeHeader === 'string' && rangeHeader.trim()) {
      const range = parseRange(rangeHeader, size);
      if (!range) {
        reply.code(416).header('Content-Range', `bytes */${size}`);
        return reply.send();
      }
      reply.code(206);
      reply.header('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
      reply.header('Content-Length', String(range.end - range.start + 1));
      return reply.send(createReadStream(filePath, { start: range.start, end: range.end }));
    }

    reply.header('Content-Length', String(size));
    return reply.send(createReadStream(filePath));
  });

  app.get('/api/compositions/:id/download', async (request, reply) => {
    const params = request.params as { id: string };
    const { row, filePath, size } = requireSucceededOutput(params.id);
    const filename = downloadFilename(row);
    reply.header('Content-Type', 'video/mp4');
    reply.header('Content-Length', String(size));
    reply.header('Content-Disposition', `attachment; filename="final-video.mp4"; filename*=UTF-8''${encodeURIComponent(filename)}`);
    reply.header('Cache-Control', 'private, max-age=0');
    return reply.send(createReadStream(filePath));
  });
}
