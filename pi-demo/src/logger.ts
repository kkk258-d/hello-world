import fs from "node:fs";
import path from "node:path";

export type LogLevel = "info" | "warn" | "error";

export type LogEntry = {
  ts: string;
  level: LogLevel;
  event: string;
  [key: string]: unknown;
};

const MAX_STRING_LENGTH = 20_000;
const MAX_ARRAY_LENGTH = 200;
const MAX_DEPTH = 8;
const RING_LIMIT = 2_000;

const SECRET_PATTERNS: RegExp[] = [
  /sk-[A-Za-z0-9_-]{8,}/g,
  /Bearer\s+[A-Za-z0-9._-]{8,}/gi,
];

function redactString(value: string): string {
  let result = value;
  for (const pattern of SECRET_PATTERNS) {
    result = result.replace(pattern, (match) => (match.toLowerCase().startsWith("bearer") ? "Bearer ***" : "sk-***"));
  }
  if (result.length > MAX_STRING_LENGTH) {
    return `${result.slice(0, MAX_STRING_LENGTH)}…（已截断，原长度 ${result.length}）`;
  }
  return result;
}

export function sanitizeValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return redactString(value);
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "symbol" || typeof value === "function") return String(value);
  if (depth >= MAX_DEPTH) return "[达到最大深度，已截断]";
  if (value instanceof Error) {
    const extra = value as Error & { code?: unknown; status?: unknown; cause?: unknown };
    return {
      name: value.name,
      message: redactString(value.message),
      code: extra.code === undefined ? null : sanitizeValue(extra.code, depth + 1),
      status: extra.status === undefined ? null : sanitizeValue(extra.status, depth + 1),
      stack: value.stack ? redactString(value.stack) : null,
      cause: extra.cause === undefined ? null : sanitizeValue(extra.cause, depth + 1),
    };
  }
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ARRAY_LENGTH).map((item) => sanitizeValue(item, depth + 1));
    if (value.length > MAX_ARRAY_LENGTH) items.push(`…（还有 ${value.length - MAX_ARRAY_LENGTH} 项已截断）`);
    return items;
  }
  if (typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (item === undefined) continue;
      result[key] = sanitizeValue(item, depth + 1);
    }
    return result;
  }
  return String(value);
}

function sanitizeRecord(data: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!data) return {};
  const sanitized = sanitizeValue(data);
  return sanitized && typeof sanitized === "object" && !Array.isArray(sanitized)
    ? (sanitized as Record<string, unknown>)
    : { data: sanitized };
}

export function errorMessageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

export class DemoLogger {
  readonly filePath: string;
  private readonly entries: LogEntry[] = [];

  constructor(filePath: string) {
    this.filePath = filePath;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    this.loadExisting();
  }

  private loadExisting(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const lines = fs.readFileSync(this.filePath, "utf8").split("\n").filter((line) => line.trim() !== "");
      for (const line of lines.slice(-500)) {
        try {
          const parsed = JSON.parse(line) as LogEntry;
          if (parsed && typeof parsed === "object" && typeof parsed.event === "string") this.entries.push(parsed);
        } catch {
          // 忽略历史文件中的损坏行
        }
      }
    } catch {
      // 历史日志读取失败不影响启动
    }
  }

  log(level: LogLevel, event: string, data?: Record<string, unknown>): void {
    const rest = sanitizeRecord(data);
    const entry: LogEntry = {
      ts: new Date().toISOString(),
      level,
      event,
      ...rest,
    };
    this.entries.push(entry);
    while (this.entries.length > RING_LIMIT) this.entries.shift();

    const line = JSON.stringify(entry);
    try {
      fs.appendFileSync(this.filePath, `${line}\n`, "utf8");
    } catch (error) {
      console.error(`[pi-demo] 写日志文件失败：${errorMessageOf(error)}`);
    }

    const suffixText = Object.keys(rest).length > 0 ? ` ${JSON.stringify(rest)}` : "";
    if (level === "error") {
      console.error(`[${entry.ts}] ERROR ${event}${suffixText}`);
    } else if (level === "warn") {
      console.warn(`[${entry.ts}] WARN ${event}${suffixText}`);
    } else {
      console.log(`[${entry.ts}] INFO ${event}${suffixText}`);
    }
  }

  info(event: string, data?: Record<string, unknown>): void {
    this.log("info", event, data);
  }

  warn(event: string, data?: Record<string, unknown>): void {
    this.log("warn", event, data);
  }

  error(event: string, data?: Record<string, unknown>): void {
    this.log("error", event, data);
  }

  recent(limit: number): LogEntry[] {
    const size = Math.max(1, Math.min(Math.floor(limit), 1_000));
    return this.entries.slice(-size);
  }
}
