import { config } from "./config";
import { DemoLogger, errorMessageOf } from "./logger";

type UnknownRecord = Record<string, unknown>;

export type AssetInfo = {
  id: string;
  originalName: string;
  kind: string;
  mime: string;
  sizeBytes: number;
  url: string;
  createdAt: number;
};

export type WorkflowBeatInfo = {
  index: number;
  role: string;
  label: string;
  text: string;
  visual: string;
  instruction: string;
  audioDuration?: number;
  start?: number;
  duration?: number;
};

export type WorkflowStepInfo = {
  key: string;
  title: string;
  status: string;
  detail?: string;
};

export type WorkflowArtifactsInfo = {
  compareImage?: string;
  previews?: string[];
  videoUrl?: string;
  durationSec?: number;
  width?: number;
  height?: number;
  sizeBytes?: number;
  audio?: Array<{ index: number; file: string; duration: number }>;
};

export type WorkflowGateInfo = {
  gate: string;
  title: string;
  description: string;
  styleOptions?: string[];
  defaultStyle?: string;
};

export type WorkflowEventInfo = {
  time: number;
  event: string;
  message: string;
};

export type WorkflowInfo = {
  id: string;
  requirement: string;
  status: string;
  statusLabel: string;
  currentStep: string;
  title: string;
  style: string;
  beats: WorkflowBeatInfo[];
  steps: WorkflowStepInfo[];
  artifacts: WorkflowArtifactsInfo;
  events: WorkflowEventInfo[];
  gate: WorkflowGateInfo | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
};

export class UpstreamError extends Error {
  readonly status: number | null;
  readonly code: string | null;
  readonly body: string | null;

  constructor(message: string, info: { status?: number; code?: string; body?: string } = {}) {
    super(message);
    this.name = "UpstreamError";
    this.status = info.status ?? null;
    this.code = info.code ?? null;
    this.body = info.body ?? null;
  }
}

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textField(record: UnknownRecord, key: string, fallback = ""): string {
  const value = record[key];
  return typeof value === "string" ? value : fallback;
}

function numberField(record: UnknownRecord, key: string, fallback = 0): number {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function optionalNumberField(record: UnknownRecord, key: string): number | undefined {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function rawSnippet(value: unknown): string {
  try {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    return text.length > 1_500 ? `${text.slice(0, 1_500)}…` : text;
  } catch {
    return String(value);
  }
}

function absoluteUpstreamUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const raw = value.trim();
  if (/^https?:\/\//i.test(raw)) return raw;
  if (raw.startsWith("/")) return `${config.videoAgentBaseUrl}${raw}`;
  return raw;
}

function parseWorkflow(raw: unknown): WorkflowInfo {
  if (!isRecord(raw)) {
    throw new UpstreamError(`上游工作流响应格式异常：不是对象。原始响应：${rawSnippet(raw)}`);
  }
  const id = textField(raw, "id");
  if (id === "") {
    throw new UpstreamError(`上游工作流响应格式异常：缺少 workflow.id。原始响应：${rawSnippet(raw)}`);
  }
  const beats: WorkflowBeatInfo[] = Array.isArray(raw.beats)
    ? raw.beats.filter(isRecord).map((beat, index) => ({
        index: numberField(beat, "index", index + 1),
        role: textField(beat, "role"),
        label: textField(beat, "label"),
        text: textField(beat, "text"),
        visual: textField(beat, "visual"),
        instruction: textField(beat, "instruction"),
        ...(optionalNumberField(beat, "audioDuration") !== undefined
          ? { audioDuration: optionalNumberField(beat, "audioDuration") }
          : {}),
        ...(optionalNumberField(beat, "start") !== undefined ? { start: optionalNumberField(beat, "start") } : {}),
        ...(optionalNumberField(beat, "duration") !== undefined
          ? { duration: optionalNumberField(beat, "duration") }
          : {}),
      }))
    : [];
  const steps: WorkflowStepInfo[] = Array.isArray(raw.steps)
    ? raw.steps.filter(isRecord).map((step) => ({
        key: textField(step, "key"),
        title: textField(step, "title"),
        status: textField(step, "status", "pending"),
        ...(textField(step, "detail") !== "" ? { detail: textField(step, "detail") } : {}),
      }))
    : [];
  const rawArtifacts = isRecord(raw.artifacts) ? raw.artifacts : {};
  const artifacts: WorkflowArtifactsInfo = {
    ...(absoluteUpstreamUrl(rawArtifacts.compareImage)
      ? { compareImage: absoluteUpstreamUrl(rawArtifacts.compareImage) }
      : {}),
    ...(Array.isArray(rawArtifacts.previews)
      ? {
          previews: rawArtifacts.previews
            .map((item) => absoluteUpstreamUrl(item))
            .filter((item): item is string => Boolean(item)),
        }
      : {}),
    ...(absoluteUpstreamUrl(rawArtifacts.videoUrl) ? { videoUrl: absoluteUpstreamUrl(rawArtifacts.videoUrl) } : {}),
    ...(optionalNumberField(rawArtifacts, "durationSec") !== undefined
      ? { durationSec: optionalNumberField(rawArtifacts, "durationSec") }
      : {}),
    ...(optionalNumberField(rawArtifacts, "width") !== undefined ? { width: optionalNumberField(rawArtifacts, "width") } : {}),
    ...(optionalNumberField(rawArtifacts, "height") !== undefined
      ? { height: optionalNumberField(rawArtifacts, "height") }
      : {}),
    ...(optionalNumberField(rawArtifacts, "sizeBytes") !== undefined
      ? { sizeBytes: optionalNumberField(rawArtifacts, "sizeBytes") }
      : {}),
    ...(Array.isArray(rawArtifacts.audio)
      ? {
          audio: rawArtifacts.audio.filter(isRecord).map((item) => ({
            index: numberField(item, "index"),
            file: textField(item, "file"),
            duration: numberField(item, "duration"),
          })),
        }
      : {}),
  };
  const rawGate = isRecord(raw.gate) ? raw.gate : null;
  const gate: WorkflowGateInfo | null = rawGate
    ? {
        gate: textField(rawGate, "gate"),
        title: textField(rawGate, "title"),
        description: textField(rawGate, "description"),
        ...(Array.isArray(rawGate.styleOptions)
          ? { styleOptions: rawGate.styleOptions.filter((item): item is string => typeof item === "string") }
          : {}),
        ...(typeof rawGate.defaultStyle === "string" ? { defaultStyle: rawGate.defaultStyle } : {}),
      }
    : null;
  const events: WorkflowEventInfo[] = Array.isArray(raw.events)
    ? raw.events.filter(isRecord).map((event) => ({
        time: numberField(event, "time"),
        event: textField(event, "event"),
        message: textField(event, "message"),
      }))
    : [];
  return {
    id,
    requirement: textField(raw, "requirement"),
    status: textField(raw, "status", "unknown"),
    statusLabel: textField(raw, "statusLabel", textField(raw, "status", "unknown")),
    currentStep: textField(raw, "currentStep"),
    title: textField(raw, "title"),
    style: textField(raw, "style", "C"),
    beats,
    steps,
    artifacts,
    events,
    gate,
    error: typeof raw.error === "string" ? raw.error : null,
    createdAt: numberField(raw, "createdAt"),
    updatedAt: numberField(raw, "updatedAt"),
  };
}

function messageFromUpstreamBody(parsed: unknown, rawText: string, status: number, statusText: string): { code?: string; message: string } {
  if (isRecord(parsed)) {
    const errorObj = isRecord(parsed.error) ? parsed.error : undefined;
    const message =
      (errorObj && typeof errorObj.message === "string" && errorObj.message) ||
      (typeof parsed.message === "string" && parsed.message) ||
      (typeof parsed.error === "string" && parsed.error) ||
      rawText.trim().slice(0, 1_500) ||
      statusText ||
      "上游返回空错误响应";
    const code =
      (errorObj && typeof errorObj.code === "string" && errorObj.code) ||
      (typeof parsed.code === "string" && parsed.code) ||
      undefined;
    return { code, message };
  }
  return { message: rawText.trim().slice(0, 1_500) || statusText || "上游返回空错误响应" };
}

type RequestOptions = {
  logger: DemoLogger;
  body?: unknown;
  timeoutMs?: number;
  quiet?: boolean;
};

async function requestJson<T>(method: "GET" | "POST", path: string, options: RequestOptions): Promise<T> {
  const { logger, body, quiet = false } = options;
  const timeoutMs = options.timeoutMs ?? config.upstreamTimeoutMs;
  const url = `${config.videoAgentBaseUrl}${path}`;
  const startedAt = Date.now();
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  if (!quiet) {
    logger.info("upstream.request.start", {
      method,
      url,
      timeoutMs,
      ...(body === undefined ? {} : { body }),
    });
  }

  try {
    const response = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const rawText = await response.text();
    let parsed: unknown;
    if (rawText.trim() !== "") {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = undefined;
      }
    }

    if (!response.ok) {
      const extracted = messageFromUpstreamBody(parsed, rawText, response.status, response.statusText);
      const suffix = extracted.code ? `（${extracted.code}）` : "";
      throw new UpstreamError(
        `上游 ${method} ${path} 返回 HTTP ${response.status}${suffix}：${extracted.message}`,
        { status: response.status, code: extracted.code, body: rawText.slice(0, 4_000) },
      );
    }

    if (parsed === undefined) {
      throw new UpstreamError(
        `上游 ${method} ${path} 返回了非 JSON 响应。原始响应：${rawSnippet(rawText)}`,
        { status: response.status, body: rawText.slice(0, 4_000) },
      );
    }

    if (!quiet) {
      logger.info("upstream.request.success", {
        method,
        url,
        status: response.status,
        durationMs: Date.now() - startedAt,
        responseBytes: rawText.length,
      });
    }
    return parsed as T;
  } catch (error) {
    const normalized = normalizeRequestError(error, method, path, url, timeoutMs, timedOut);
    logger.error("upstream.request.failed", {
      method,
      url,
      durationMs: Date.now() - startedAt,
      errorName: normalized.name,
      errorMessage: normalized.message,
      status: normalized.status,
      code: normalized.code,
      body: normalized.body,
      stack: normalized.stack,
    });
    throw normalized;
  } finally {
    clearTimeout(timer);
  }
}

function normalizeRequestError(
  error: unknown,
  method: string,
  path: string,
  url: string,
  timeoutMs: number,
  timedOut: boolean,
): UpstreamError {
  if (error instanceof UpstreamError) return error;
  if (timedOut) {
    return new UpstreamError(`请求上游 ${method} ${path} 超时（${timeoutMs}ms）`);
  }
  if (error instanceof Error) {
    const cause = (error as Error & { cause?: unknown }).cause;
    const causeRecord = isRecord(cause) ? cause : undefined;
    const causeCode = causeRecord && typeof causeRecord.code === "string" ? causeRecord.code : undefined;
    const causeMessage =
      (causeRecord && typeof causeRecord.message === "string" && causeRecord.message) ||
      (cause instanceof Error ? cause.message : cause === undefined ? "" : String(cause));
    const detail = causeCode || causeMessage ? `（原因：${[causeCode, causeMessage].filter(Boolean).join(" / ")}）` : "";
    return new UpstreamError(`请求上游 ${method} ${url} 失败：${error.message}${detail}`, {
      code: causeCode,
    });
  }
  return new UpstreamError(`请求上游 ${method} ${url} 失败：${String(error)}`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function checkUpstreamHealth(logger: DemoLogger): Promise<void> {
  try {
    const data = await requestJson<unknown>("GET", "/api/health", { logger, timeoutMs: 3_000 });
    const record = isRecord(data) ? data : {};
    logger.info("upstream.health", {
      ok: true,
      service: textField(record, "service"),
      workflowApi: true,
      bailianKeyConfigured: record.bailianKeyConfigured === true,
    });
  } catch (error) {
    logger.warn("upstream.health", { ok: false, errorMessage: errorMessageOf(error) });
  }
}

export async function fetchAssets(logger: DemoLogger): Promise<AssetInfo[]> {
  const data = await requestJson<unknown>("GET", "/api/assets", { logger });
  if (!isRecord(data) || !Array.isArray(data.assets)) {
    throw new UpstreamError(`上游 GET /api/assets 返回格式异常：缺少 assets 数组。原始响应：${rawSnippet(data)}`);
  }
  return data.assets.filter(isRecord).map((asset) => ({
    id: textField(asset, "id"),
    originalName: textField(asset, "originalName"),
    kind: textField(asset, "kind", "unknown"),
    mime: textField(asset, "mime"),
    sizeBytes: numberField(asset, "sizeBytes"),
    url: textField(asset, "url"),
    createdAt: numberField(asset, "createdAt"),
  }));
}

export async function startWorkflow(requirement: string, style: string, logger: DemoLogger): Promise<WorkflowInfo> {
  const data = await requestJson<unknown>("POST", "/api/workflows", {
    logger,
    body: { requirement, style },
  });
  if (!isRecord(data) || !isRecord(data.workflow)) {
    throw new UpstreamError(`上游 POST /api/workflows 返回格式异常：缺少 workflow。原始响应：${rawSnippet(data)}`);
  }
  return parseWorkflow(data.workflow);
}

export async function fetchWorkflow(id: string, logger: DemoLogger, quiet = false): Promise<WorkflowInfo> {
  const data = await requestJson<unknown>("GET", `/api/workflows/${encodeURIComponent(id)}`, { logger, quiet });
  if (!isRecord(data) || !isRecord(data.workflow)) {
    throw new UpstreamError(
      `上游 GET /api/workflows/${id} 返回格式异常：缺少 workflow。原始响应：${rawSnippet(data)}`,
    );
  }
  return parseWorkflow(data.workflow);
}

export async function approveWorkflow(
  id: string,
  decision: { gate: "storyboard" | "video"; allow: boolean; style?: string; reason?: string },
  logger: DemoLogger,
): Promise<WorkflowInfo> {
  const data = await requestJson<unknown>("POST", `/api/workflows/${encodeURIComponent(id)}/approve`, {
    logger,
    body: decision,
  });
  if (!isRecord(data) || !isRecord(data.workflow)) {
    throw new UpstreamError(
      `上游 POST /api/workflows/${id}/approve 返回格式异常：缺少 workflow。原始响应：${rawSnippet(data)}`,
    );
  }
  return parseWorkflow(data.workflow);
}

export async function fetchWorkflows(logger: DemoLogger): Promise<WorkflowInfo[]> {
  const data = await requestJson<unknown>("GET", "/api/workflows?limit=10", { logger });
  if (!isRecord(data) || !Array.isArray(data.workflows)) {
    throw new UpstreamError(`上游 GET /api/workflows 返回格式异常：缺少 workflows 数组。原始响应：${rawSnippet(data)}`);
  }
  return data.workflows.filter(isRecord).map((item) => parseWorkflow(item));
}

export async function waitForWorkflowStatus(
  id: string,
  targetStatuses: string[],
  logger: DemoLogger,
  options: { label: string; timeoutMs: number },
): Promise<WorkflowInfo> {
  const deadline = Date.now() + options.timeoutMs;
  let lastStatus = "";
  let lastWorkflow: WorkflowInfo | null = null;
  while (Date.now() < deadline) {
    const workflow = await fetchWorkflow(id, logger, true);
    lastWorkflow = workflow;
    if (workflow.status !== lastStatus) {
      lastStatus = workflow.status;
      logger.info("workflow.status_changed", {
        workflowId: id,
        status: workflow.status,
        statusLabel: workflow.statusLabel,
        currentStep: workflow.currentStep,
        error: workflow.error,
        waitingFor: options.label,
      });
    }
    if (targetStatuses.includes(workflow.status)) return workflow;
    if (workflow.status === "failed" || workflow.status === "rejected") return workflow;
    await sleep(1_500);
  }
  const suffix = lastWorkflow
    ? `最后状态：${lastWorkflow.status}（${lastWorkflow.statusLabel}）${lastWorkflow.error ? `，错误：${lastWorkflow.error}` : ""}`
    : "尚未获取到状态";
  throw new UpstreamError(`等待工作流 ${id} 进入「${options.label}」超时（${options.timeoutMs}ms），${suffix}`);
}
