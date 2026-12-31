import { randomUUID } from 'node:crypto';
import { config } from '../config';
import { db } from '../db';
import { isBailianTextConfigured, streamBailianText, type ChatTurn } from './bailian';

export type AspectRatio = '16:9' | '9:16' | '1:1';

export interface StoryboardShot {
  id: string;
  index: number;
  title: string;
  description: string;
  prompt: string;
  negativePrompt: string;
  durationSec: number;
  aspectRatio: AspectRatio;
}

export interface StoryboardRow {
  id: string;
  requirement: string;
  title: string;
  script: string;
  shots_json: string;
  source: 'model' | 'fallback';
  model: string | null;
  status: 'draft' | 'confirmed';
  created_at: number;
  updated_at: number;
}

export interface StoryboardDto {
  id: string;
  requirement: string;
  title: string;
  script: string;
  shots: StoryboardShot[];
  source: 'model' | 'fallback';
  model: string | null;
  status: 'draft' | 'confirmed';
  createdAt: number;
  updatedAt: number;
}

const MAX_TITLE = 80;
const MAX_SCRIPT = 4000;
const MAX_SHOT_PROMPT = 1500;
const MAX_NEGATIVE_PROMPT = 500;
const MAX_DESCRIPTION = 500;

function normalizeAspectRatio(value: unknown): AspectRatio {
  return value === '9:16' || value === '1:1' ? value : '16:9';
}

function normalizeDuration(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) {
    return 5;
  }
  return Math.min(15, Math.max(2, Math.round(parsed)));
}

function asText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/**
 * 规范化分镜数组：兼容模型输出与前端编辑提交。
 * keepIds=true 时沿用传入的分镜 id（用于校验前端编辑的是已有分镜）。
 */
export function normalizeShots(raw: unknown, options: { keepIds?: boolean } = {}): StoryboardShot[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const shots: StoryboardShot[] = [];
  const usedIds = new Set<string>();
  raw.slice(0, config.video.maxShots).forEach((item, order) => {
    if (!item || typeof item !== 'object') {
      return;
    }
    const record = item as Record<string, unknown>;
    const prompt = asText(record.prompt, MAX_SHOT_PROMPT);
    const title = asText(record.title, 40) || `镜头 ${order + 1}`;
    const description = asText(record.description, MAX_DESCRIPTION) || title;
    if (!prompt) {
      return;
    }
    let id = options.keepIds && typeof record.id === 'string' ? record.id.trim() : '';
    if (!id || usedIds.has(id)) {
      id = `shot-${order + 1}-${randomUUID().slice(0, 6)}`;
    }
    usedIds.add(id);
    shots.push({
      id,
      index: order + 1,
      title,
      description,
      prompt,
      negativePrompt: asText(record.negativePrompt, MAX_NEGATIVE_PROMPT),
      durationSec: normalizeDuration(record.durationSec),
      aspectRatio: normalizeAspectRatio(record.aspectRatio),
    });
  });
  return shots;
}

export function parseShots(shotsJson: string): StoryboardShot[] {
  try {
    const parsed: unknown = JSON.parse(shotsJson);
    return normalizeShots(parsed, { keepIds: true });
  } catch {
    return [];
  }
}

export function serializeStoryboard(row: StoryboardRow): StoryboardDto {
  return {
    id: row.id,
    requirement: row.requirement,
    title: row.title,
    script: row.script,
    shots: parseShots(row.shots_json),
    source: row.source,
    model: row.model,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function getStoryboardRow(id: string): StoryboardRow | undefined {
  return db.prepare('SELECT * FROM storyboards WHERE id = ?').get(id) as StoryboardRow | undefined;
}

function buildStoryboardSystemPrompt(): string {
  return [
    '你是一名短视频导演兼分镜师。请根据用户需求输出一份可直接用于 AI 视频生成的脚本与分镜方案。',
    '只输出一个 JSON 对象，不要输出 Markdown 代码块、解释或其它文字。JSON 结构如下：',
    '{"title":"方案标题","script":"完整脚本（含画面、旁白/台词、节奏说明）","shots":[{"title":"镜头标题","description":"画面描述","prompt":"用于文生视频模型的单镜头提示词","negativePrompt":"反向提示词","durationSec":5,"aspectRatio":"16:9"}]}',
    '要求：',
    '1. shots 为 2-5 个镜头，每个镜头只描述一个连续画面，避免多镜头切换。',
    '2. 每个 shot.prompt 用中文写清主体、动作、场景、镜头运动、光线与风格，长度不超过 300 字，不要出现“第1个镜头”等编号。',
    '3. durationSec 为 2-15 的整数，默认 5；aspectRatio 只能是 "16:9"、"9:16" 或 "1:1"。',
    '4. 所有字段必须是合法 JSON 字符串/数字，不要使用注释或尾随逗号。',
  ].join('\n');
}

function extractJsonObject(text: string): Record<string, unknown> | null {
  const cleaned = text.replace(/```(?:json)?/gi, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(cleaned.slice(start, end + 1));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function buildFallbackStoryboard(requirement: string): {
  title: string;
  script: string;
  shots: StoryboardShot[];
} {
  const brief = requirement.replace(/\s+/g, ' ').trim();
  const short = brief.length > 16 ? `${brief.slice(0, 16)}…` : brief;
  const baseStyle = '电影感画面，自然光影，构图稳定，细节清晰';
  const rawShots = [
    {
      title: '开场建立场景',
      description: `远景/全景交代环境与氛围，引出主题「${short}」`,
      prompt: `${brief}。全景镜头缓慢推进，交代场景与氛围，${baseStyle}。`,
      negativePrompt: '低分辨率，画面模糊，文字水印，畸形，闪烁',
    },
    {
      title: '主体动作特写',
      description: '中近景聚焦主体与核心动作，突出情绪和细节',
      prompt: `${brief}。中近景跟随主体动作，镜头轻微平移，突出情绪与细节，${baseStyle}。`,
      negativePrompt: '低分辨率，画面模糊，多余手指，比例失调，文字水印',
    },
    {
      title: '收束定格',
      description: '镜头拉远或定格收尾，留出余韵',
      prompt: `${brief}。镜头缓缓拉远并定格收尾，氛围完整，${baseStyle}。`,
      negativePrompt: '低分辨率，画面模糊，画面抖动，文字水印',
    },
  ];
  return {
    title: `${short} · 分镜方案`,
    script: [
      `主题：${brief}`,
      '第一镜（开场）：建立场景与整体氛围，用全景让观众快速进入情境。',
      '第二镜（发展）：切到中近景，聚焦主体动作与情绪，节奏递进。',
      '第三镜（收尾）：镜头拉远并定格，形成完整叙事闭环。',
      '说明：未配置百炼文本模型（BAILIAN_API_KEY / BAILIAN_TEXT_MODEL），以上为本地兜底分镜，可直接编辑后确认生成。',
    ].join('\n'),
    shots: normalizeShots(rawShots),
  };
}

export async function generateStoryboardContent(requirement: string): Promise<{
  title: string;
  script: string;
  shots: StoryboardShot[];
  source: 'model' | 'fallback';
  model: string | null;
}> {
  if (!isBailianTextConfigured()) {
    const fallback = buildFallbackStoryboard(requirement);
    return { ...fallback, source: 'fallback', model: null };
  }

  const messages: ChatTurn[] = [
    { role: 'system', content: buildStoryboardSystemPrompt() },
    { role: 'user', content: `用户需求：${requirement}` },
  ];
  let text = '';
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.video.storyboardTextTimeoutMs);
  try {
    await streamBailianText(messages, (delta) => {
      text += delta;
    }, controller.signal);
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error(`文本模型生成分镜超时（${Math.round(config.video.storyboardTextTimeoutMs / 1000)} 秒未完成）`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }

  const parsed = extractJsonObject(text);
  if (!parsed) {
    throw new Error('文本模型返回内容不是合法 JSON，无法解析分镜方案');
  }
  const shots = normalizeShots(parsed.shots);
  if (shots.length === 0) {
    throw new Error('文本模型返回的分镜为空或缺少 prompt 字段');
  }
  return {
    title: asText(parsed.title, MAX_TITLE) || '视频分镜方案',
    script: asText(parsed.script, MAX_SCRIPT) || requirement,
    shots,
    source: 'model',
    model: config.bailian.textModel,
  };
}
