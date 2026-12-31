import { db } from '../db';
import { broadcastEvent } from '../realtime';
import { isBailianTextConfigured, streamBailianText, type ChatTurn } from './bailian';

export interface AssetRow {
  id: string;
  original_name: string;
  kind: 'image' | 'video' | 'audio';
  mime: string;
  size_bytes: number;
  storage_key: string;
  created_at: number;
}

export interface MessageRow {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  asset_ids: string;
  status: 'streaming' | 'completed' | 'failed';
  error: string | null;
  created_at: number;
  updated_at: number;
}

export interface MessageDto {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  assetIds: string[];
  status: 'streaming' | 'completed' | 'failed';
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

const KIND_LABELS: Record<AssetRow['kind'], string> = {
  image: '图片',
  video: '视频',
  audio: '音乐',
};

function parseAssetIds(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export function serializeMessage(row: MessageRow): MessageDto {
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    assetIds: parseAssetIds(row.asset_ids),
    status: row.status,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)}MB`;
}

function describeAssets(assets: AssetRow[]): string {
  if (assets.length === 0) {
    return '当前没有上传任何素材。';
  }
  return assets
    .map(
      (asset, index) =>
        `${index + 1}. [${KIND_LABELS[asset.kind]}] ${asset.original_name}（${asset.mime}，${formatMb(asset.size_bytes)}）`,
    )
    .join('\n');
}

function buildSystemPrompt(assets: AssetRow[]): string {
  return [
    '你是一个视频创作智能体，当前只处于「素材分析与方案讨论」阶段。',
    '不要生成视频，不要声称已经生成或编辑了素材；你目前只能看到素材的文件名、类型、大小等元数据，看不到图片/视频/音频的具体内容。',
    '请根据用户消息与以下素材信息，用简洁中文回复，结构建议：素材概览、可用性/缺口分析、下一步脚本或分镜建议。',
    '如果用户请求超出当前阶段（例如直接生成视频），请说明当前阶段只能先分析素材和规划方案。',
    '',
    '用户已上传的素材信息：',
    describeAssets(assets),
  ].join('\n');
}

function buildFallbackReply(userContent: string, assets: AssetRow[]): string {
  const counts = { image: 0, video: 0, audio: 0 };
  for (const asset of assets) {
    counts[asset.kind] += 1;
  }

  const lines: string[] = [
    '【本地降级回复】未检测到百炼文本模型配置（BAILIAN_API_KEY / BAILIAN_TEXT_MODEL 为空），本次没有调用真实模型。',
    '',
    '一、素材概览',
  ];

  if (assets.length === 0) {
    lines.push('当前还没有上传素材。');
  } else {
    lines.push(`共 ${assets.length} 个素材：图片 ${counts.image} 个、视频 ${counts.video} 个、音乐 ${counts.audio} 个。`);
    assets.forEach((asset, index) => {
      lines.push(`${index + 1}. [${KIND_LABELS[asset.kind]}] ${asset.original_name}（${formatMb(asset.size_bytes)}）`);
    });
  }

  lines.push('', '二、可用性分析（仅基于元数据）');
  if (counts.image > 0) {
    lines.push(`- 图片 ${counts.image} 个：可作为图生视频的首帧、参考图或画面氛围参考。`);
  }
  if (counts.video > 0) {
    lines.push(`- 视频 ${counts.video} 个：可作为参考视频或后续剪辑素材（本阶段不进行转码与剪辑）。`);
  }
  if (counts.audio > 0) {
    lines.push(`- 音乐 ${counts.audio} 个：可作为背景音乐或配音参考。`);
  }
  if (assets.length === 0) {
    lines.push('- 建议先上传至少 1 张图片或 1 段视频，再继续描述成片需求。');
  }

  lines.push('', '三、下一步建议');
  lines.push('- 请补充目标时长、画幅（如 9:16 / 16:9）和风格；确认后再进入脚本与分镜阶段。');
  lines.push(`- 你的最近一条消息是：「${userContent.slice(0, 80)}${userContent.length > 80 ? '…' : ''}」`);

  return lines.join('\n');
}

function chunkText(text: string, size: number): string[] {
  const chars = Array.from(text);
  const chunks: string[] = [];
  for (let index = 0; index < chars.length; index += size) {
    chunks.push(chars.slice(index, index + size).join(''));
  }
  return chunks;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getMessageRow(id: string): MessageRow | undefined {
  return db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as MessageRow | undefined;
}

export async function generateAssistantReply(params: {
  assistantId: string;
  userContent: string;
  assets: AssetRow[];
}): Promise<void> {
  const { assistantId, userContent, assets } = params;
  const updateMessage = db.prepare(
    'UPDATE messages SET content = ?, status = ?, error = ?, updated_at = ? WHERE id = ?',
  );

  let content = '';
  let lastPersistedAt = 0;

  const persist = (status: 'streaming' | 'completed' | 'failed', error: string | null = null) => {
    updateMessage.run(content, status, error, Date.now(), assistantId);
    lastPersistedAt = Date.now();
  };

  const appendDelta = (delta: string, throttled = true) => {
    content += delta;
    broadcastEvent({
      type: 'chat.delta',
      messageId: assistantId,
      delta,
      time: new Date().toISOString(),
    });
    if (!throttled || Date.now() - lastPersistedAt >= 250) {
      persist('streaming');
    }
  };

  try {
    if (isBailianTextConfigured()) {
      const messages: ChatTurn[] = [
        { role: 'system', content: buildSystemPrompt(assets) },
        { role: 'user', content: userContent },
      ];
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 60_000);
      try {
        await streamBailianText(messages, (delta) => appendDelta(delta), controller.signal);
      } finally {
        clearTimeout(timeout);
      }
    } else {
      const fallback = buildFallbackReply(userContent, assets);
      for (const chunk of chunkText(fallback, 16)) {
        appendDelta(chunk);
        await delay(18);
      }
    }

    persist('completed');
    const row = getMessageRow(assistantId);
    if (row) {
      broadcastEvent({
        type: 'chat.done',
        message: serializeMessage(row),
        time: new Date().toISOString(),
      });
    }
  } catch (error) {
    const isAbort = error instanceof Error && error.name === 'AbortError';
    const message = isAbort
      ? '百炼文本模型请求超时，请稍后重试'
      : error instanceof Error
        ? error.message
        : '生成回复失败';
    persist('failed', message);
    broadcastEvent({
      type: 'chat.error',
      messageId: assistantId,
      error: message,
      content,
      time: new Date().toISOString(),
    });
  }
}
