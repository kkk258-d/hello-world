import { config } from '../config';

/**
 * 阿里云百炼视频生成原生异步接口封装。
 * 官方文档：
 * - 创建任务：POST {host}/api/v1/services/aigc/video-generation/video-synthesis（必须带 X-DashScope-Async: enable）
 * - 查询任务：GET  {host}/api/v1/tasks/{task_id}
 * - 取消任务：POST {host}/api/v1/tasks/{task_id}/cancel（仅 PENDING 可取消）
 * 状态流转：PENDING -> RUNNING -> SUCCEEDED / FAILED / CANCELED / UNKNOWN
 */

export type VideoProviderErrorKind = 'config' | 'network' | 'timeout' | 'http' | 'parse';

export class VideoProviderError extends Error {
  readonly kind: VideoProviderErrorKind;
  readonly httpStatus?: number;
  readonly code?: string;
  readonly requestId?: string;
  /** 请求是否可能已被服务端受理（超时 / 网络中断 / 5xx / 返回缺少 task_id） */
  readonly ambiguous: boolean;

  constructor(
    message: string,
    options: {
      kind: VideoProviderErrorKind;
      httpStatus?: number;
      code?: string;
      requestId?: string;
      ambiguous: boolean;
    },
  ) {
    super(message);
    this.name = 'VideoProviderError';
    this.kind = options.kind;
    this.httpStatus = options.httpStatus;
    this.code = options.code;
    this.requestId = options.requestId;
    this.ambiguous = options.ambiguous;
  }
}

export interface CreateVideoTaskInput {
  model: string;
  prompt: string;
  negativePrompt?: string;
  durationSec: number;
  aspectRatio: string;
}

export interface CreateVideoTaskResult {
  taskId: string;
  taskStatus: string;
  requestId: string | null;
}

export interface ProviderTaskSnapshot {
  taskId: string;
  taskStatus: string;
  videoUrl: string | null;
  code: string | null;
  message: string | null;
  submitTime: string | null;
  scheduledTime: string | null;
  endTime: string | null;
  usage: unknown;
  requestId: string | null;
}

export type VideoModelFamily = 'vidu' | 'wan3' | 'wan-legacy';

export function detectVideoModelFamily(model: string): VideoModelFamily {
  const lower = model.trim().toLowerCase();
  if (lower.startsWith('vidu/')) {
    return 'vidu';
  }
  if (lower.startsWith('wan3')) {
    return 'wan3';
  }
  return 'wan-legacy';
}

export function isVideoGenerationConfigured(): boolean {
  return Boolean(config.bailian.apiKey && config.bailian.videoModel);
}

export function videoConfigSummary() {
  return {
    apiKeyConfigured: Boolean(config.bailian.apiKey),
    videoModelConfigured: Boolean(config.bailian.videoModel),
    videoModel: config.bailian.videoModel || null,
    textModelConfigured: Boolean(config.bailian.apiKey && config.bailian.textModel),
    textModel: config.bailian.textModel || null,
    apiBaseHost: new URL(config.bailian.videoApiBaseUrl).host,
  };
}

function normalizeAspectRatio(value: string): '16:9' | '9:16' | '1:1' {
  if (value === '9:16' || value === '1:1') {
    return value;
  }
  return '16:9';
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, Math.round(value)));
}

function pickSize(aspectRatio: string, ratios: Record<'16:9' | '9:16' | '1:1', string>): string {
  return ratios[normalizeAspectRatio(aspectRatio)];
}

/**
 * 按官方文档为不同模型拼装 parameters，避免传入模型不支持的参数。
 */
export function buildCreatePayload(input: CreateVideoTaskInput): Record<string, unknown> {
  const model = input.model.trim();
  const family = detectVideoModelFamily(model);
  const lower = model.toLowerCase();
  const ratio = normalizeAspectRatio(input.aspectRatio);
  const promptInput: Record<string, unknown> = { prompt: input.prompt };
  if (input.negativePrompt && input.negativePrompt.trim() && family !== 'vidu') {
    promptInput.negative_prompt = input.negativePrompt.trim();
  }

  if (family === 'vidu') {
    const isQ3 = lower.includes('viduq3');
    const duration = clampInt(input.durationSec, 1, isQ3 ? 16 : 10);
    const size = pickSize(ratio, { '16:9': '1280*720', '9:16': '720*1280', '1:1': '1280*1280' });
    return {
      model,
      input: promptInput,
      parameters: { resolution: '720P', size, duration, watermark: false },
    };
  }

  if (family === 'wan3') {
    const duration = clampInt(input.durationSec, 2, 30);
    return {
      model,
      input: promptInput,
      parameters: { resolution: '720P', ratio, duration, prompt_extend: true, watermark: false },
    };
  }

  // wan2.6 / wan2.5 / wan2.2 / wanx2.1 等旧版协议
  const params: Record<string, unknown> = { prompt_extend: true, watermark: false };
  if (lower.startsWith('wan2.2')) {
    // wan2.2 仅支持 480P / 1080P
    params.size = pickSize(ratio, { '16:9': '832*480', '9:16': '480*832', '1:1': '624*624' });
    // duration 固定 5 秒，不传该参数
  } else {
    // wan2.6 / wan2.5 / wanx2.1、以及无法识别的新模型：按 720P 档位传参
    params.size = pickSize(ratio, { '16:9': '1280*720', '9:16': '720*1280', '1:1': '960*960' });
  }

  if (lower.startsWith('wan2.6')) {
    params.duration = clampInt(input.durationSec, 2, 15);
  } else if (lower.startsWith('wan2.5')) {
    params.duration = input.durationSec > 5 ? 10 : 5;
  }

  return { model, input: promptInput, parameters: params };
}

function toSnippet(text: string, max = 200): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, max);
}

function errorCauseDetail(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as Error & { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code) {
      return `${error.message}（${cause.code}）`;
    }
    return error.message;
  }
  return String(error);
}

async function requestProvider(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  action: string,
): Promise<{ status: number; ok: boolean; bodyText: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const bodyText = await response.text().catch(() => '');
    return { status: response.status, ok: response.ok, bodyText };
  } catch (error) {
    const isAbort = error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
    if (isAbort) {
      throw new VideoProviderError(`请求百炼${action}超时（${timeoutMs}ms 未收到响应）`, {
        kind: 'timeout',
        ambiguous: true,
      });
    }
    throw new VideoProviderError(`请求百炼${action}网络失败：${errorCauseDetail(error)}`, {
      kind: 'network',
      ambiguous: true,
    });
  } finally {
    clearTimeout(timer);
  }
}

function parseJsonSafe(bodyText: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(bodyText);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function extractError(parsed: Record<string, unknown> | null, bodyText: string): {
  code: string | null;
  message: string | null;
  requestId: string | null;
} {
  const output = parsed && typeof parsed.output === 'object' && parsed.output !== null
    ? (parsed.output as Record<string, unknown>)
    : null;
  return {
    code: asString(parsed?.code) ?? asString(output?.code),
    message: asString(parsed?.message) ?? asString(output?.message) ?? (bodyText ? toSnippet(bodyText) : null),
    requestId: asString(parsed?.request_id),
  };
}

function authHeaders(): Record<string, string> {
  if (!config.bailian.apiKey) {
    throw new VideoProviderError('未配置 BAILIAN_API_KEY，无法调用百炼视频生成接口', {
      kind: 'config',
      code: 'VIDEO_API_KEY_NOT_CONFIGURED',
      ambiguous: false,
    });
  }
  return {
    Authorization: `Bearer ${config.bailian.apiKey}`,
  };
}

export async function createBailianVideoTask(input: CreateVideoTaskInput): Promise<CreateVideoTaskResult> {
  const headers = authHeaders();
  const payload = buildCreatePayload(input);
  const url = `${config.bailian.videoApiBaseUrl}/api/v1/services/aigc/video-generation/video-synthesis`;
  const response = await requestProvider(
    url,
    {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
        'X-DashScope-Async': 'enable',
      },
      body: JSON.stringify(payload),
    },
    config.video.requestTimeoutMs,
    '创建视频任务',
  );

  const parsed = parseJsonSafe(response.bodyText);
  if (!response.ok) {
    const err = extractError(parsed, response.bodyText);
    const code = err.code ?? `HTTP_${response.status}`;
    throw new VideoProviderError(
      `百炼创建任务失败（HTTP ${response.status}，${code}）：${err.message ?? '未返回错误详情'}`,
      {
        kind: 'http',
        httpStatus: response.status,
        code,
        requestId: err.requestId ?? undefined,
        // 5xx 可能已在服务端创建任务，按“结果未知”处理，避免自动重试造成重复扣费
        ambiguous: response.status >= 500,
      },
    );
  }

  const output = parsed && typeof parsed.output === 'object' && parsed.output !== null
    ? (parsed.output as Record<string, unknown>)
    : null;
  const taskId = asString(output?.task_id);
  if (!parsed || !taskId) {
    throw new VideoProviderError(
      `百炼创建任务响应缺少 output.task_id：${toSnippet(response.bodyText) || '空响应'}`,
      { kind: 'parse', code: 'MISSING_TASK_ID', ambiguous: true },
    );
  }

  return {
    taskId,
    taskStatus: asString(output?.task_status) ?? 'PENDING',
    requestId: asString(parsed.request_id),
  };
}

export async function fetchBailianVideoTask(taskId: string): Promise<ProviderTaskSnapshot> {
  const headers = authHeaders();
  const url = `${config.bailian.videoApiBaseUrl}/api/v1/tasks/${encodeURIComponent(taskId)}`;
  const response = await requestProvider(url, { method: 'GET', headers }, config.video.requestTimeoutMs, '查询视频任务');
  const parsed = parseJsonSafe(response.bodyText);

  if (!response.ok) {
    const err = extractError(parsed, response.bodyText);
    throw new VideoProviderError(
      `百炼查询任务失败（HTTP ${response.status}，${err.code ?? `HTTP_${response.status}`}）：${err.message ?? '未返回错误详情'}`,
      {
        kind: 'http',
        httpStatus: response.status,
        code: err.code ?? `HTTP_${response.status}`,
        requestId: err.requestId ?? undefined,
        ambiguous: false,
      },
    );
  }

  const output = parsed && typeof parsed.output === 'object' && parsed.output !== null
    ? (parsed.output as Record<string, unknown>)
    : null;
  const taskStatus = asString(output?.task_status);
  if (!parsed || !output || !taskStatus) {
    throw new VideoProviderError(
      `百炼查询任务响应缺少 output.task_status：${toSnippet(response.bodyText) || '空响应'}`,
      { kind: 'parse', code: 'MISSING_TASK_STATUS', ambiguous: false },
    );
  }

  return {
    taskId: asString(output.task_id) ?? taskId,
    taskStatus,
    videoUrl: asString(output.video_url),
    code: asString(output.code),
    message: asString(output.message),
    submitTime: asString(output.submit_time),
    scheduledTime: asString(output.scheduled_time),
    endTime: asString(output.end_time),
    usage: parsed.usage ?? null,
    requestId: asString(parsed.request_id),
  };
}

export async function cancelBailianVideoTask(taskId: string): Promise<void> {
  const headers = authHeaders();
  const url = `${config.bailian.videoApiBaseUrl}/api/v1/tasks/${encodeURIComponent(taskId)}/cancel`;
  const response = await requestProvider(url, { method: 'POST', headers }, config.video.requestTimeoutMs, '取消视频任务');
  if (!response.ok) {
    const parsed = parseJsonSafe(response.bodyText);
    const err = extractError(parsed, response.bodyText);
    throw new VideoProviderError(
      `百炼取消任务失败（HTTP ${response.status}，${err.code ?? `HTTP_${response.status}`}）：${err.message ?? '未返回错误详情'}`,
      {
        kind: 'http',
        httpStatus: response.status,
        code: err.code ?? `HTTP_${response.status}`,
        requestId: err.requestId ?? undefined,
        ambiguous: false,
      },
    );
  }
}
