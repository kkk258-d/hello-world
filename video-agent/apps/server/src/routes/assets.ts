import { randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { config, type UploadKind } from '../config';
import { db } from '../db';
import { ApiError } from '../errors';

interface AssetRow {
  id: string;
  original_name: string;
  kind: UploadKind;
  mime: string;
  size_bytes: number;
  storage_key: string;
  created_at: number;
}

interface ExtensionMeta {
  kind: UploadKind;
  mime: string;
}

const EXTENSION_MIME: Record<string, ExtensionMeta> = {
  jpg: { kind: 'image', mime: 'image/jpeg' },
  jpeg: { kind: 'image', mime: 'image/jpeg' },
  png: { kind: 'image', mime: 'image/png' },
  webp: { kind: 'image', mime: 'image/webp' },
  gif: { kind: 'image', mime: 'image/gif' },
  mp4: { kind: 'video', mime: 'video/mp4' },
  mov: { kind: 'video', mime: 'video/quicktime' },
  webm: { kind: 'video', mime: 'video/webm' },
  mp3: { kind: 'audio', mime: 'audio/mpeg' },
  wav: { kind: 'audio', mime: 'audio/wav' },
  m4a: { kind: 'audio', mime: 'audio/mp4' },
  ogg: { kind: 'audio', mime: 'audio/ogg' },
};

const MB = 1024 * 1024;

function roundMb(bytes: number): number {
  return Math.round((bytes / MB) * 10) / 10;
}

function findExtensionSpec(ext: string) {
  const meta = EXTENSION_MIME[ext];
  if (!meta) {
    return null;
  }
  const kindSpec = config.uploads.kinds[meta.kind];
  if (!(kindSpec.extensions as readonly string[]).includes(ext)) {
    return null;
  }
  return { ...meta, label: kindSpec.label, maxBytes: kindSpec.maxBytes };
}

function hasValidMagic(buffer: Buffer, ext: string): boolean {
  switch (ext) {
    case 'jpg':
    case 'jpeg':
      return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    case 'png':
      return (
        buffer.length >= 8 &&
        buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      );
    case 'gif':
      return buffer.length >= 6 && buffer.subarray(0, 3).toString('ascii') === 'GIF';
    case 'webp':
      return (
        buffer.length >= 12 &&
        buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buffer.subarray(8, 12).toString('ascii') === 'WEBP'
      );
    case 'mp4':
    case 'mov':
    case 'm4a':
      return buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp';
    case 'webm':
      return (
        buffer.length >= 4 &&
        buffer[0] === 0x1a &&
        buffer[1] === 0x45 &&
        buffer[2] === 0xdf &&
        buffer[3] === 0xa3
      );
    case 'mp3':
      return (
        (buffer.length >= 3 && buffer.subarray(0, 3).toString('ascii') === 'ID3') ||
        (buffer.length >= 2 && buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0)
      );
    case 'wav':
      return (
        buffer.length >= 12 &&
        buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buffer.subarray(8, 12).toString('ascii') === 'WAVE'
      );
    case 'ogg':
      return buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === 'OggS';
    default:
      return false;
  }
}

function toAssetDto(row: AssetRow) {
  return {
    id: row.id,
    originalName: row.original_name,
    kind: row.kind,
    mime: row.mime,
    sizeBytes: row.size_bytes,
    url: `/api/assets/${row.id}/file`,
    createdAt: row.created_at,
  };
}

export function countAssets(): number {
  const row = db.prepare('SELECT COUNT(*) AS count FROM assets').get() as { count: number };
  return row.count;
}

export function registerAssetRoutes(app: FastifyInstance): void {
  app.get('/api/assets/limits', async () => ({
    maxAssets: config.uploads.maxAssets,
    maxBatchFiles: config.uploads.maxBatchFiles,
    currentCount: countAssets(),
    kinds: {
      image: {
        label: config.uploads.kinds.image.label,
        extensions: [...config.uploads.kinds.image.extensions],
        maxMB: roundMb(config.uploads.kinds.image.maxBytes),
      },
      video: {
        label: config.uploads.kinds.video.label,
        extensions: [...config.uploads.kinds.video.extensions],
        maxMB: roundMb(config.uploads.kinds.video.maxBytes),
      },
      audio: {
        label: config.uploads.kinds.audio.label,
        extensions: [...config.uploads.kinds.audio.extensions],
        maxMB: roundMb(config.uploads.kinds.audio.maxBytes),
      },
    },
  }));

  app.get('/api/assets', async () => {
    const rows = db
      .prepare('SELECT * FROM assets ORDER BY created_at DESC, rowid DESC')
      .all() as unknown as AssetRow[];
    return { assets: rows.map(toAssetDto) };
  });

  app.post('/api/assets', async (request, reply) => {
    const query = request.query as { filename?: unknown };
    const originalName = typeof query.filename === 'string' ? path.basename(query.filename.trim()) : '';
    if (!originalName) {
      throw new ApiError(400, 'MISSING_FILENAME', '缺少文件名参数 filename');
    }

    const ext = path.extname(originalName).toLowerCase().replace(/^\./, '');
    const spec = findExtensionSpec(ext);
    if (!spec) {
      throw new ApiError(415, 'UNSUPPORTED_FORMAT', `不支持的文件格式：${ext ? `.${ext}` : '无扩展名'}`);
    }

    if (countAssets() >= config.uploads.maxAssets) {
      throw new ApiError(409, 'ASSET_LIMIT_REACHED', `素材数量已达上限（${config.uploads.maxAssets} 个）`);
    }

    if (!Buffer.isBuffer(request.body) || request.body.length === 0) {
      throw new ApiError(400, 'EMPTY_FILE', '上传内容为空');
    }
    const buffer = request.body;

    if (buffer.length > spec.maxBytes) {
      throw new ApiError(
        413,
        'FILE_TOO_LARGE',
        `${spec.label}大小不能超过 ${roundMb(spec.maxBytes)}MB（当前 ${(buffer.length / MB).toFixed(2)}MB）`,
      );
    }

    if (!hasValidMagic(buffer, ext)) {
      throw new ApiError(415, 'FORMAT_MISMATCH', `文件内容与扩展名 .${ext} 不匹配`);
    }

    const id = randomUUID();
    const storageKey = `${id}.${ext}`;
    await mkdir(config.uploads.dir, { recursive: true });
    const filePath = path.join(config.uploads.dir, storageKey);

    try {
      await writeFile(filePath, buffer);
    } catch {
      throw new ApiError(500, 'STORAGE_WRITE_FAILED', '保存文件失败，请稍后重试');
    }

    const createdAt = Date.now();
    try {
      db.prepare(
        'INSERT INTO assets (id, original_name, kind, mime, size_bytes, storage_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).run(id, originalName, spec.kind, spec.mime, buffer.length, storageKey, createdAt);
    } catch {
      await unlink(filePath).catch(() => undefined);
      throw new ApiError(500, 'DB_WRITE_FAILED', '记录素材信息失败，请稍后重试');
    }

    reply.code(201);
    return {
      asset: {
        id,
        originalName,
        kind: spec.kind,
        mime: spec.mime,
        sizeBytes: buffer.length,
        url: `/api/assets/${id}/file`,
        createdAt,
      },
    };
  });

  app.get('/api/assets/:id/file', async (request, reply) => {
    const params = request.params as { id: string };
    const row = db.prepare('SELECT * FROM assets WHERE id = ?').get(params.id) as AssetRow | undefined;
    if (!row) {
      throw new ApiError(404, 'ASSET_NOT_FOUND', '素材不存在');
    }
    const filePath = path.join(config.uploads.dir, row.storage_key);
    if (!existsSync(filePath)) {
      throw new ApiError(404, 'ASSET_FILE_MISSING', '素材文件不存在');
    }
    reply.header('Content-Type', row.mime);
    reply.header('Content-Length', String(row.size_bytes));
    reply.header('Cache-Control', 'private, max-age=3600');
    return reply.send(createReadStream(filePath));
  });
}
