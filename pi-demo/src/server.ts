import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  AssistantEntry,
  createRegistry,
  Harness,
  ToolResultEntry,
  UserEntry,
} from "@earendil-works/pi-durable";
import type {
  Conversation,
  ConversationView,
  EntryRecord,
  Report,
  TaskId,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { AssistantMessage, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import { config, MODEL_REF } from "./config";
import { DemoLogger, errorMessageOf } from "./logger";
import { createDemoModels } from "./model";
import { buildState, contentToText } from "./state";
import { ApprovalDecisionSignal, createDemoExtension } from "./tools";
import { checkUpstreamHealth } from "./videoAgentClient";

type UnknownRecord = Record<string, unknown>;

class HttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
  }
}

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  res.end(body);
}

function sendHtml(res: http.ServerResponse, html: string): void {
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "content-length": Buffer.byteLength(html),
    "cache-control": "no-store",
  });
  res.end(html);
}

async function readJsonBody(req: http.IncomingMessage, maxBytes = 64 * 1024): Promise<UnknownRecord> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += buffer.length;
    if (total > maxBytes) {
      throw new HttpError(413, "BODY_TOO_LARGE", `请求体超过 ${maxBytes} 字节限制`);
    }
    chunks.push(buffer);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (raw === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new HttpError(400, "INVALID_JSON", `请求体不是合法 JSON：${errorMessageOf(error)}`);
  }
  if (!isRecord(parsed)) {
    throw new HttpError(400, "INVALID_BODY", "请求体必须是 JSON 对象");
  }
  return parsed;
}

function logEntryCommitted(logger: DemoLogger, entry: EntryRecord): void {
  const message = entry.model?.[0];
  if (UserEntry.is(entry) && message?.role === "user") {
    const user = message as UserMessage;
    logger.info("entry.committed", {
      entryId: entry.id,
      kind: entry.kind,
      role: "user",
      text: contentToText(user.content),
      timestamp: user.timestamp,
    });
    return;
  }
  if (AssistantEntry.is(entry) && message?.role === "assistant") {
    const assistant = message as AssistantMessage;
    const toolCalls = assistant.content
      .filter((block) => block.type === "toolCall")
      .map((block) => ({ id: block.id, name: block.name, arguments: block.arguments }));
    logger.info("entry.committed", {
      entryId: entry.id,
      kind: entry.kind,
      role: "assistant",
      text: contentToText(assistant.content),
      toolCalls,
      stopReason: assistant.stopReason,
      errorMessage: assistant.errorMessage ?? null,
      usage: assistant.usage,
    });
    return;
  }
  if (ToolResultEntry.is(entry) && message?.role === "toolResult") {
    const result = message as ToolResultMessage;
    logger.info("entry.committed", {
      entryId: entry.id,
      kind: entry.kind,
      role: "toolResult",
      toolName: result.toolName,
      toolCallId: result.toolCallId,
      isError: result.isError === true,
      text: contentToText(result.content),
      details: (result.details ?? null) as unknown,
      diagnostics: entry.data?.diagnostics ?? null,
      durationMs: result.durationMs ?? null,
    });
    return;
  }
  logger.info("entry.committed", { entryId: entry.id, kind: entry.kind, hasModel: Boolean(entry.model) });
}

function logReport(logger: DemoLogger, report: Report): void {
  const info: Record<string, unknown> = {
    reportKind: report.kind,
    errorName: report.error instanceof Error ? report.error.name : typeof report.error,
    errorMessage: errorMessageOf(report.error),
    errorStack: report.error instanceof Error ? report.error.stack : undefined,
  };
  if ("task" in report) info.task = report.task;
  if ("extension" in report) info.extension = report.extension ?? null;
  if ("callback" in report) info.callback = report.callback;
  if ("reason" in report) info.reason = report.reason;
  if ("restarts" in report) info.restarts = report.restarts;
  logger.error("harness.report", info);
}

async function main(): Promise<void> {
  const logger = new DemoLogger(config.logFile);
  const startedAt = new Date().toISOString();
  logger.info("server.starting", {
    pid: process.pid,
    node: process.version,
    host: config.host,
    port: config.port,
    dataDir: config.dataDir,
    dbPath: config.dbPath,
    logFile: config.logFile,
    videoAgentBaseUrl: config.videoAgentBaseUrl,
    upstreamTimeoutMs: config.upstreamTimeoutMs,
    modelProvider: config.modelProvider,
    modelId: config.modelId,
    modelKind: "local-scripted-faux",
    pipeline: "hf-short-video-pipeline",
    workflowWaitMs: config.workflowWaitMs,
    renderWaitMs: config.renderWaitMs,
    realVideoCallsEnabled: false,
    approvalTtlMs: config.approvalTtlMs,
  });

  const context = BACKGROUND_CONTEXT;
  const storage = await openNodeSqliteStorage(config.dbPath);
  const registry = createRegistry();
  registry.install(createDemoExtension(logger));
  const { models } = createDemoModels();

  const harness = await Harness.open(
    storage,
    {
      models,
      registry,
      settings: { toolExecution: "sequential" },
      onReport: (report) => logReport(logger, report),
    },
    context,
  );

  const root: Conversation = await harness.root(context, {
    agent: { model: MODEL_REF, maxTurns: config.maxTurns },
  });
  await root.configure({ model: MODEL_REF, maxTurns: config.maxTurns }, context);
  harness.resume();

  const watch = await root.watch(context, { min: 200, max: 400 });
  let latestView: ConversationView = watch.value;
  const seenEntryIds = new Set(latestView.entries.map((entry) => entry.id));
  let lastPendingKey = "";
  let lastRunFailureKey = "";

  const initial = buildState(latestView, String(root.id));
  lastPendingKey = JSON.stringify(initial.pendingApprovals.map((item) => `${item.taskId}:${item.name}:${item.key}`));
  lastRunFailureKey = JSON.stringify(initial.runFailure ?? null);
  logger.info("session.restored", {
    conversationId: root.id,
    entryCount: latestView.entries.length,
    messageCount: initial.messages.length,
    busy: initial.busy,
    pendingApprovals: initial.pendingApprovals.map((item) => ({
      taskId: item.taskId,
      name: item.name,
      key: item.key,
      arguments: item.arguments,
    })),
    latestWorkflowId: initial.latestWorkflow?.id ?? null,
    runFailure: initial.runFailure,
  });

  const handleViewChange = (view: ConversationView): void => {
    for (const entry of view.entries) {
      if (seenEntryIds.has(entry.id)) continue;
      seenEntryIds.add(entry.id);
      logEntryCommitted(logger, entry);
    }
    const state = buildState(view, String(root.id));
    const pendingKey = JSON.stringify(state.pendingApprovals.map((item) => `${item.taskId}:${item.name}:${item.key}`));
    if (pendingKey !== lastPendingKey) {
      lastPendingKey = pendingKey;
      logger.info("approval.pending_changed", {
        pendingApprovals: state.pendingApprovals.map((item) => ({
          taskId: item.taskId,
          name: item.name,
          label: item.label,
          key: item.key,
          arguments: item.arguments,
        })),
      });
    }
    const failureKey = JSON.stringify(state.runFailure ?? null);
    if (failureKey !== lastRunFailureKey) {
      lastRunFailureKey = failureKey;
      if (state.runFailure) {
        logger.error("run.failed", { reason: state.runFailure.reason, detail: state.runFailure.detail });
      }
    }
  };

  watch.start(async (call) => {
    try {
      if (call.kind === "failed") {
        logger.error("watch.failed", {
          errorName: call.error instanceof Error ? call.error.name : typeof call.error,
          errorMessage: errorMessageOf(call.error),
          errorStack: call.error instanceof Error ? call.error.stack : undefined,
        });
        return;
      }
      latestView = call.value;
      handleViewChange(call.value);
    } catch (error) {
      logger.error("watch.listener_failed", {
        errorName: error instanceof Error ? error.name : typeof error,
        errorMessage: errorMessageOf(error),
        errorStack: error instanceof Error ? error.stack : undefined,
      });
    }
  });

  void harness.closed.then(
    (end) => {
      if (end.kind === "failed") {
        logger.error("session.failed", {
          errorName: end.error instanceof Error ? end.error.name : typeof end.error,
          errorMessage: errorMessageOf(end.error),
          errorStack: end.error instanceof Error ? end.error.stack : undefined,
        });
      } else {
        logger.info("session.closed", {});
      }
    },
    (error) => {
      logger.error("session.closed_unexpectedly", { errorMessage: errorMessageOf(error) });
    },
  );

  const indexFile = path.join(config.publicDir, "index.html");

  const route = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    const method = (req.method ?? "GET").toUpperCase();
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const pathname = url.pathname;

    if (method === "GET" && (pathname === "/" || pathname === "/index.html")) {
      const html = fs.readFileSync(indexFile, "utf8");
      sendHtml(res, html);
      return;
    }

    if (method === "GET" && pathname === "/api/health") {
      const state = buildState(latestView, String(root.id));
      sendJson(res, 200, {
        ok: true,
        service: "pi-demo",
        time: new Date().toISOString(),
        startedAt,
        pid: process.pid,
        node: process.version,
        model: state.model,
        videoAgentBaseUrl: config.videoAgentBaseUrl,
        upstreamTimeoutMs: config.upstreamTimeoutMs,
        workflowWaitMs: config.workflowWaitMs,
        renderWaitMs: config.renderWaitMs,
        pipeline: "hf-short-video-pipeline",
        realVideoCallsEnabled: false,
        dataDir: config.dataDir,
        dbPath: config.dbPath,
        logFile: config.logFile,
        pendingApprovals: state.pendingApprovals.length,
      });
      return;
    }

    if (method === "GET" && pathname === "/api/state") {
      sendJson(res, 200, buildState(latestView, String(root.id)));
      return;
    }

    if (method === "GET" && pathname === "/api/logs") {
      const rawLimit = url.searchParams.get("limit");
      const parsedLimit = rawLimit === null ? 200 : Number(rawLimit);
      const limit = Number.isFinite(parsedLimit) ? parsedLimit : 200;
      sendJson(res, 200, { logs: logger.recent(limit) });
      return;
    }

    if (method === "POST" && pathname === "/api/messages") {
      const parsed = await readJsonBody(req);
      const message = typeof parsed.message === "string" ? parsed.message.trim() : "";
      if (message === "") {
        throw new HttpError(400, "EMPTY_MESSAGE", "请输入需求内容（message 不能为空）");
      }
      if (message.length > 20_000) {
        throw new HttpError(400, "MESSAGE_TOO_LONG", `需求内容过长：${message.length} 字符，Demo 上限为 20000 字符`);
      }
      const requestId =
        typeof parsed.requestId === "string" && parsed.requestId.trim() !== ""
          ? parsed.requestId.trim().slice(0, 128)
          : randomUUID();

      const submission = await root.submit(
        { type: "input", content: message, requestId, whenBusy: "followUp" },
        context,
      );
      logger.info("message.submitted", {
        submissionId: submission.id,
        requestId,
        length: message.length,
        text: message,
      });
      void submission.wait(context).then(
        (settled) => {
          logger.info("submission.settled", {
            submissionId: settled.id,
            requestId: settled.requestId ?? requestId,
            status: settled.status,
            reason: settled.status === "unanswered" ? settled.reason : null,
            detail: settled.status === "unanswered" ? (settled.detail ?? null) : null,
          });
        },
        (error) => {
          logger.error("submission.wait_failed", {
            submissionId: submission.id,
            requestId,
            errorMessage: errorMessageOf(error),
            errorStack: error instanceof Error ? error.stack : undefined,
          });
        },
      );
      sendJson(res, 202, { ok: true, submissionId: submission.id, requestId, status: "accepted" });
      return;
    }

    const approvalMatch = /^\/api\/approvals\/([^/]+)$/.exec(pathname);
    if (method === "POST" && approvalMatch) {
      let taskId: string;
      try {
        taskId = decodeURIComponent(approvalMatch[1] ?? "");
      } catch (error) {
        throw new HttpError(400, "INVALID_TASK_ID", `审批任务 ID 无效：${errorMessageOf(error)}`);
      }
      const parsed = await readJsonBody(req);
      if (typeof parsed.allow !== "boolean") {
        throw new HttpError(400, "INVALID_ALLOW", "allow 必须是布尔值 true 或 false");
      }
      const allow = parsed.allow;
      const reason = typeof parsed.reason === "string" ? parsed.reason.trim().slice(0, 500) : "";
      const state = buildState(latestView, String(root.id));
      const pending = state.pendingApprovals.find((item) => String(item.taskId) === taskId);
      if (!pending) {
        throw new HttpError(
          409,
          "APPROVAL_NOT_PENDING",
          `没有找到等待审批的任务 ${taskId}（可能已处理、已过期或页面状态过旧，请刷新页面）`,
        );
      }
      const signalReason = reason || (allow ? "用户在页面确认" : "用户在页面拒绝");
      const result = await harness.signal(
        pending.taskId as unknown as TaskId,
        ApprovalDecisionSignal,
        pending.key,
        { allow, reason: signalReason },
        context,
      );
      logger.info("approval.signal", {
        taskId,
        tool: pending.name,
        key: pending.key,
        allow,
        reason: signalReason,
        result,
      });
      if (result !== "delivered" && result !== "duplicate") {
        throw new HttpError(
          409,
          "APPROVAL_SIGNAL_FAILED",
          `审批信号发送失败（${result}）：任务 ${taskId} 可能已结束或等待键已过期`,
        );
      }
      sendJson(res, 200, { ok: true, result, taskId, tool: pending.name });
      return;
    }

    if (method !== "GET" && method !== "POST") {
      throw new HttpError(405, "METHOD_NOT_ALLOWED", `不支持的 HTTP 方法：${method}`);
    }
    throw new HttpError(404, "NOT_FOUND", `接口不存在：${method} ${pathname}`);
  };

  const server = http.createServer((req, res) => {
    const startedRequestAt = Date.now();
    const method = (req.method ?? "GET").toUpperCase();
    const rawUrl = req.url ?? "/";
    res.on("finish", () => {
      logger.info("http.request", {
        method,
        path: rawUrl,
        status: res.statusCode,
        durationMs: Date.now() - startedRequestAt,
      });
    });
    void route(req, res).catch((error) => {
      const status = error instanceof HttpError ? error.status : 500;
      const code = error instanceof HttpError ? error.code : "INTERNAL_ERROR";
      const message = errorMessageOf(error);
      logger.error("http.error", {
        method,
        path: rawUrl,
        status,
        code,
        errorName: error instanceof Error ? error.name : typeof error,
        errorMessage: message,
        errorStack: error instanceof Error ? error.stack : undefined,
      });
      if (!res.headersSent) {
        sendJson(res, status, { error: { code, message } });
      } else {
        res.end();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, () => resolve());
  });

  logger.info("server.started", {
    url: `http://${config.host}:${config.port}`,
    dataDir: config.dataDir,
    videoAgentBaseUrl: config.videoAgentBaseUrl,
    model: "local-scripted-faux",
    realVideoCallsEnabled: false,
  });
  console.log(`Pi Demo 已启动：http://${config.host}:${config.port}`);
  console.log(`- 数据目录：${config.dataDir}`);
  console.log(`- 已有后端：${config.videoAgentBaseUrl}`);
  console.log("- 工作流：hf-short-video-pipeline（脚本 → 原型 → 确认分镜 → TTS/合成 → 确认视频 → 本地渲染 → 验收）");
  console.log("- 真实百炼视频生成计费接口：已禁用（确认后使用本地 HyperFrames 渲染）");

  void checkUpstreamHealth(logger);

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info("server.shutdown.start", { signal });
    try {
      server.close();
      server.closeAllConnections?.();
    } catch (error) {
      logger.warn("server.shutdown.http_close_failed", { errorMessage: errorMessageOf(error) });
    }
    try {
      await watch.stop();
    } catch (error) {
      logger.warn("server.shutdown.watch_stop_failed", { errorMessage: errorMessageOf(error) });
    }
    try {
      await harness.close(context);
    } catch (error) {
      logger.error("server.shutdown.harness_close_failed", {
        errorMessage: errorMessageOf(error),
        errorStack: error instanceof Error ? error.stack : undefined,
      });
    }
    logger.info("server.shutdown.done", { signal });
    process.exit(0);
  };

  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
  process.on("unhandledRejection", (reason) => {
    logger.error("process.unhandled_rejection", {
      errorName: reason instanceof Error ? reason.name : typeof reason,
      errorMessage: errorMessageOf(reason),
      errorStack: reason instanceof Error ? reason.stack : undefined,
    });
  });
  process.on("uncaughtException", (error) => {
    logger.error("process.uncaught_exception", {
      errorName: error.name,
      errorMessage: error.message,
      errorStack: error.stack,
    });
    process.exit(1);
  });
}

main().catch((error) => {
  const message = errorMessageOf(error);
  console.error(`[pi-demo] 启动失败：${message}`);
  if (error instanceof Error && error.stack) console.error(error.stack);
  process.exit(1);
});
