import { createHash } from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import { defineExtension, defineSignal, defineTool, GenerationTask, hook, section, ToolTask } from "@earendil-works/pi-durable";
import type { HookApi, ToolHookCall } from "@earendil-works/pi-durable";
import { bool, obj, str } from "@earendil-works/pi-schema";
import { config } from "./config";
import type { DemoLogger } from "./logger";
import { errorMessageOf } from "./logger";
import {
  approveWorkflow,
  fetchAssets,
  fetchWorkflows,
  startWorkflow,
  waitForWorkflowStatus,
  type AssetInfo,
  type WorkflowInfo,
} from "./videoAgentClient";

type JsonObject = { [key: string]: JsonValue };

export const TOOL_LABELS: Record<string, string> = {
  analyze_assets: "分析素材",
  start_workflow: "启动工作流（脚本与原型）",
  confirm_storyboard: "确认分镜",
  confirm_video_generation: "确认生成视频",
  query_workflows: "查询工作流",
};

export const ALLOWED_TOOLS = new Set(Object.keys(TOOL_LABELS));
export const GATED_TOOLS = new Set(["confirm_storyboard", "confirm_video_generation"]);

export function toolLabel(name: string): string {
  return TOOL_LABELS[name] ?? name;
}

export const ApprovalDecisionSignal = defineSignal({
  name: "pi-demo.approval",
  version: 1,
  schema: obj({
    allow: bool(),
    reason: str(),
  }),
});

export function approvalKey(name: string, args: unknown): string {
  const digest = createHash("sha256").update(JSON.stringify(args)).digest("hex").slice(0, 24);
  return `${name}:${digest}`;
}

const AnalyzeAssetsParams = obj({});
const StartWorkflowParams = obj({
  requirement: str({ description: "用户的视频创作需求（原样传给 video-agent 工作流，最多 5000 字）" }),
  style: str({ description: "分镜风格 A / B / C，默认 C" }),
});
const ConfirmStoryboardParams = obj({
  workflowId: str({ description: "等待确认分镜的工作流 ID" }),
  style: str({ description: "选定的风格 A / B / C，默认 C" }),
});
const ConfirmVideoParams = obj({
  workflowId: str({ description: "等待确认生成视频的工作流 ID" }),
});
const QueryWorkflowsParams = obj({});

function assetDetails(assets: AssetInfo[]): JsonObject {
  return {
    count: assets.length,
    assets: assets.map((asset) => ({
      id: asset.id,
      originalName: asset.originalName,
      kind: asset.kind,
      mime: asset.mime,
      sizeBytes: asset.sizeBytes,
      url: asset.url,
      createdAt: asset.createdAt,
    })),
  };
}

function summarizeAssetKinds(assets: AssetInfo[]): Record<string, number> {
  const byKind: Record<string, number> = {};
  for (const asset of assets) {
    const key = asset.kind || "unknown";
    byKind[key] = (byKind[key] ?? 0) + 1;
  }
  return byKind;
}

function workflowDetails(workflow: WorkflowInfo): JsonObject {
  const artifacts: JsonObject = {
    previews: workflow.artifacts.previews ?? [],
    audio: (workflow.artifacts.audio ?? []).map((item) => ({
      index: item.index,
      file: item.file,
      duration: item.duration,
    })),
  };
  if (workflow.artifacts.compareImage) artifacts.compareImage = workflow.artifacts.compareImage;
  if (workflow.artifacts.videoUrl) artifacts.videoUrl = workflow.artifacts.videoUrl;
  if (workflow.artifacts.durationSec !== undefined) artifacts.durationSec = workflow.artifacts.durationSec;
  if (workflow.artifacts.width !== undefined) artifacts.width = workflow.artifacts.width;
  if (workflow.artifacts.height !== undefined) artifacts.height = workflow.artifacts.height;
  if (workflow.artifacts.sizeBytes !== undefined) artifacts.sizeBytes = workflow.artifacts.sizeBytes;
  return {
    id: workflow.id,
    requirement: workflow.requirement,
    status: workflow.status,
    statusLabel: workflow.statusLabel,
    currentStep: workflow.currentStep,
    title: workflow.title,
    style: workflow.style,
    beats: workflow.beats.map((beat) => ({
      index: beat.index,
      role: beat.role,
      label: beat.label,
      text: beat.text,
      visual: beat.visual,
      instruction: beat.instruction,
    })),
    steps: workflow.steps.map((step) => ({
      key: step.key,
      title: step.title,
      status: step.status,
      ...(step.detail ? { detail: step.detail } : {}),
    })),
    artifacts,
    gate: workflow.gate
      ? {
          gate: workflow.gate.gate,
          title: workflow.gate.title,
          description: workflow.gate.description,
          ...(workflow.gate.styleOptions ? { styleOptions: workflow.gate.styleOptions } : {}),
          ...(workflow.gate.defaultStyle ? { defaultStyle: workflow.gate.defaultStyle } : {}),
        }
      : null,
    error: workflow.error,
    createdAt: workflow.createdAt,
    updatedAt: workflow.updatedAt,
  };
}

function errorResult(error: unknown): {
  output: Array<{ type: "text"; text: string }>;
  isError: true;
  details: JsonObject;
} {
  const message = errorMessageOf(error);
  return {
    output: [{ type: "text", text: message }],
    isError: true,
    details: { error: message },
  };
}

function logToolFailure(logger: DemoLogger, tool: string, taskId: unknown, error: unknown, extra: Record<string, unknown> = {}): void {
  logger.error("tool.failed", {
    tool,
    taskId,
    ...extra,
    errorName: error instanceof Error ? error.name : typeof error,
    errorMessage: errorMessageOf(error),
    errorStack: error instanceof Error ? error.stack : undefined,
  });
}

export function createDemoExtension(logger: DemoLogger) {
  const analyzeAssetsTool = defineTool<typeof AnalyzeAssetsParams>({
    name: "analyze_assets",
    description:
      "读取并分析 video-agent 已上传的素材清单（只读，调用 GET /api/assets）。不生成视频、不产生费用。",
    parameters: AnalyzeAssetsParams,
    replay: "safe",
    execute: async (_args, api) => {
      logger.info("tool.start", { tool: "analyze_assets", taskId: api.taskId, callId: api.callId, mode: "read-only" });
      try {
        const assets = await fetchAssets(logger);
        const byKind = summarizeAssetKinds(assets);
        const totalBytes = assets.reduce((sum, asset) => sum + (Number.isFinite(asset.sizeBytes) ? asset.sizeBytes : 0), 0);
        const totalMb = Number((totalBytes / (1024 * 1024)).toFixed(2));
        const kindText = Object.entries(byKind)
          .map(([kind, count]) => `${kind} ${count} 个`)
          .join("，");
        const listText =
          assets.length === 0
            ? "当前没有已上传素材；后续将仅根据文字需求生成 6 beat 脚本。"
            : assets
                .map(
                  (asset, index) =>
                    `${index + 1}. ${asset.originalName || asset.id}（${asset.kind}，${(asset.sizeBytes / 1024).toFixed(1)} KB）`,
                )
                .join("\n");
        const outputText = `素材分析完成：共 ${assets.length} 个素材${kindText ? `（${kindText}）` : ""}，总大小 ${totalMb} MB。\n${listText}`;
        const details: JsonObject = { ...assetDetails(assets), byKind, totalBytes, totalMb };
        logger.info("tool.success", {
          tool: "analyze_assets",
          taskId: api.taskId,
          callId: api.callId,
          count: assets.length,
          byKind,
          totalBytes,
        });
        return { output: [{ type: "text", text: outputText }], details };
      } catch (error) {
        logToolFailure(logger, "analyze_assets", api.taskId, error);
        return errorResult(error);
      }
    },
  });

  const startWorkflowTool = defineTool<typeof StartWorkflowParams>({
    name: "start_workflow",
    description:
      "调用 POST /api/workflows，按 hf-short-video-pipeline 技能工作流生成 6 beat 脚本和三套风格原型，并停在“确认分镜”。不调用计费视频生成接口。",
    parameters: StartWorkflowParams,
    replay: "unsafe",
    execute: async (args, api) => {
      const style = args.style === "A" || args.style === "B" ? args.style : "C";
      logger.info("tool.start", {
        tool: "start_workflow",
        taskId: api.taskId,
        callId: api.callId,
        requirement: args.requirement,
        requirementLength: args.requirement.length,
        style,
      });
      try {
        const created = await startWorkflow(args.requirement, style, logger);
        logger.info("workflow.created", {
          tool: "start_workflow",
          taskId: api.taskId,
          workflowId: created.id,
          status: created.status,
        });
        const settled = await waitForWorkflowStatus(created.id, ["awaiting_storyboard"], logger, {
          label: "等待脚本与三套风格原型生成完成（awaiting_storyboard）",
          timeoutMs: config.workflowWaitMs,
        });
        if (settled.status !== "awaiting_storyboard") {
          throw new Error(
            `工作流未进入“等待确认分镜”：当前状态 ${settled.status}（${settled.statusLabel}）${settled.error ? `；真实错误：${settled.error}` : ""}`,
          );
        }
        const beatLines = settled.beats
          .map((beat) => `${String(beat.index).padStart(2, "0")}. [${beat.role}] ${beat.label}\n   文案：${beat.text}\n   画面：${beat.visual}`)
          .join("\n");
        const outputText = [
          `工作流已启动并停在“确认分镜”（workflowId=${settled.id}）。`,
          `标题：${settled.title}`,
          `状态：${settled.statusLabel}（${settled.status}）`,
          `默认风格：${settled.style}`,
          `6 beat 脚本：`,
          beatLines || "（无脚本内容）",
          settled.artifacts.compareImage
            ? `三套风格原型对比图：${settled.artifacts.compareImage}`
            : "三套风格原型对比图：未返回",
        ].join("\n");
        logger.info("tool.success", {
          tool: "start_workflow",
          taskId: api.taskId,
          callId: api.callId,
          workflowId: settled.id,
          title: settled.title,
          beatCount: settled.beats.length,
          status: settled.status,
          compareImage: settled.artifacts.compareImage ?? null,
        });
        return {
          output: [{ type: "text", text: outputText }],
          details: { workflow: workflowDetails(settled) },
        };
      } catch (error) {
        logToolFailure(logger, "start_workflow", api.taskId, error);
        return errorResult(error);
      }
    },
  });

  const confirmStoryboardTool = defineTool<typeof ConfirmStoryboardParams>({
    name: "confirm_storyboard",
    description:
      "人工确认停点：必须等待用户在页面确认分镜。确认后调用 POST /api/workflows/:id/approve（storyboard），后端调用真实百炼 TTS 与本地合成，并停在“确认生成视频”。",
    parameters: ConfirmStoryboardParams,
    replay: "unsafe",
    execute: async (args, api) => {
      const style = args.style === "A" || args.style === "B" ? args.style : "C";
      logger.info("tool.start", {
        tool: "confirm_storyboard",
        taskId: api.taskId,
        callId: api.callId,
        workflowId: args.workflowId,
        style,
        mode: "real-tts-and-local-composition",
      });
      try {
        const approved = await approveWorkflow(
          args.workflowId,
          {
            gate: "storyboard",
            allow: true,
            style,
            reason: "用户在 Pi Demo 页面确认分镜",
          },
          logger,
        );
        logger.info("approval.upstream_sent", {
          tool: "confirm_storyboard",
          taskId: api.taskId,
          workflowId: args.workflowId,
          gate: "storyboard",
          style,
          upstreamStatus: approved.status,
        });
        const settled = await waitForWorkflowStatus(args.workflowId, ["awaiting_video"], logger, {
          label: "等待配音与正式合成完成（awaiting_video）",
          timeoutMs: config.workflowWaitMs,
        });
        if (settled.status !== "awaiting_video") {
          throw new Error(
            `工作流未进入“等待确认生成视频”：当前状态 ${settled.status}（${settled.statusLabel}）${settled.error ? `；真实错误：${settled.error}` : ""}`,
          );
        }
        const previewCount = settled.artifacts.previews?.length ?? 0;
        const outputText = [
          `用户已确认分镜（workflowId=${settled.id}，风格 ${settled.style}）。`,
          `已调用真实百炼 TTS 合成 ${settled.artifacts.audio?.length ?? 0} 段配音并生成 BGM / 音效。`,
          `正式合成页面已通过 HyperFrames check 与抽帧校验（${previewCount} 张预览），当前停在“确认生成视频”。`,
          "尚未渲染成片；需要等待你在页面第二次确认。",
        ].join("\n");
        logger.info("tool.success", {
          tool: "confirm_storyboard",
          taskId: api.taskId,
          callId: api.callId,
          workflowId: settled.id,
          style: settled.style,
          status: settled.status,
          audioCount: settled.artifacts.audio?.length ?? 0,
          previewCount,
          durationSec: settled.artifacts.durationSec ?? null,
          realVideoApiCalled: false,
        });
        return {
          output: [{ type: "text", text: outputText }],
          details: { workflow: workflowDetails(settled), storyboardConfirmed: true, realVideoApiCalled: false },
        };
      } catch (error) {
        logToolFailure(logger, "confirm_storyboard", api.taskId, error, { workflowId: args.workflowId });
        return errorResult(error);
      }
    },
  });

  const confirmVideoGenerationTool = defineTool<typeof ConfirmVideoParams>({
    name: "confirm_video_generation",
    description:
      "人工确认停点：必须等待用户在页面点击“确认生成视频”。确认后调用 POST /api/workflows/:id/approve（video），后端本地 HyperFrames 渲染 out.mp4 并 ffprobe 验收；不调用百炼视频生成计费接口。",
    parameters: ConfirmVideoParams,
    replay: "unsafe",
    execute: async (args, api) => {
      logger.info("tool.start", {
        tool: "confirm_video_generation",
        taskId: api.taskId,
        callId: api.callId,
        workflowId: args.workflowId,
        mode: "local-hyperframes-render",
        realVideoApiCalled: false,
      });
      try {
        const approved = await approveWorkflow(
          args.workflowId,
          {
            gate: "video",
            allow: true,
            reason: "用户在 Pi Demo 页面确认生成视频",
          },
          logger,
        );
        logger.info("approval.upstream_sent", {
          tool: "confirm_video_generation",
          taskId: api.taskId,
          workflowId: args.workflowId,
          gate: "video",
          upstreamStatus: approved.status,
        });
        const settled = await waitForWorkflowStatus(args.workflowId, ["completed"], logger, {
          label: "等待 HyperFrames 渲染与 ffprobe 验收完成（completed）",
          timeoutMs: config.renderWaitMs,
        });
        if (settled.status !== "completed") {
          throw new Error(
            `工作流未完成渲染：当前状态 ${settled.status}（${settled.statusLabel}）${settled.error ? `；真实错误：${settled.error}` : ""}`,
          );
        }
        const { videoUrl, width, height, durationSec, sizeBytes } = settled.artifacts;
        const sizeMb = sizeBytes ? (sizeBytes / (1024 * 1024)).toFixed(2) : "-";
        const outputText = [
          `用户已确认生成视频，工作流已完成（workflowId=${settled.id}）。`,
          `本地 HyperFrames 渲染完成并通过 ffprobe 验收：${width ?? "-"}×${height ?? "-"}，时长 ${durationSec?.toFixed(2) ?? "-"}s，大小 ${sizeMb} MB。`,
          `成片地址：${videoUrl ?? "未返回"}`,
          "说明：成片由本地 HyperFrames 渲染，未调用百炼视频生成计费接口。",
        ].join("\n");
        logger.info("tool.success", {
          tool: "confirm_video_generation",
          taskId: api.taskId,
          callId: api.callId,
          workflowId: settled.id,
          status: settled.status,
          width,
          height,
          durationSec,
          sizeBytes,
          videoUrl,
          realVideoApiCalled: false,
          charged: false,
        });
        return {
          output: [{ type: "text", text: outputText }],
          details: {
            workflow: workflowDetails(settled),
            videoConfirmed: true,
            realVideoApiCalled: false,
            charged: false,
          },
        };
      } catch (error) {
        logToolFailure(logger, "confirm_video_generation", api.taskId, error, { workflowId: args.workflowId });
        return errorResult(error);
      }
    },
  });

  const queryWorkflowsTool = defineTool<typeof QueryWorkflowsParams>({
    name: "query_workflows",
    description: "查询 video-agent 最近的工作流列表（只读，调用 GET /api/workflows?limit=10）。",
    parameters: QueryWorkflowsParams,
    replay: "safe",
    execute: async (_args, api) => {
      logger.info("tool.start", { tool: "query_workflows", taskId: api.taskId, callId: api.callId, mode: "read-only" });
      try {
        const workflows = await fetchWorkflows(logger);
        const lines = workflows.map((workflow, index) => {
          const meta = `${workflow.beats.length} beat · 风格 ${workflow.style}${workflow.artifacts.durationSec ? ` · ${workflow.artifacts.durationSec.toFixed(2)}s` : ""}`;
          const errorText = workflow.error ? ` · 错误：${workflow.error}` : "";
          return `${index + 1}. ${workflow.id}｜${workflow.title || workflow.requirement.slice(0, 24)}｜${workflow.statusLabel}（${workflow.status}）｜${meta}${errorText}`;
        });
        const outputText =
          workflows.length === 0
            ? "查询工作流完成：当前没有工作流。"
            : `查询工作流完成：共 ${workflows.length} 条工作流。\n${lines.join("\n")}`;
        logger.info("tool.success", {
          tool: "query_workflows",
          taskId: api.taskId,
          callId: api.callId,
          count: workflows.length,
        });
        return {
          output: [{ type: "text", text: outputText }],
          details: { count: workflows.length, workflows: workflows.map(workflowDetails) },
        };
      } catch (error) {
        logToolFailure(logger, "query_workflows", api.taskId, error);
        return errorResult(error);
      }
    },
  });

  const demoPolicySection = section("demo-policy", () =>
    [
      "你是视频创作工作流 Demo Agent，运行在 Pi Durable 中。",
      "视频制作按 hf-short-video-pipeline 技能沉淀的固定工作流执行：启动工作流生成 6 beat 脚本与三套风格原型 → 确认分镜（真实百炼 TTS + 本地合成）→ 确认生成视频（本地 HyperFrames 渲染 + ffprobe 验收）→ 查询工作流。",
      `只能使用以下白名单工具：${Array.from(ALLOWED_TOOLS).join("、")}。`,
      "禁止执行系统命令、删除文件、覆盖视频、调用真实计费视频生成接口。",
      "两个确认停点 confirm_storyboard 与 confirm_video_generation 必须等待用户在页面操作，不能自动通过。",
      "当前 Demo 使用本地脚本化确定性模型驱动，不调用外部 LLM；工具失败时必须原样报告真实错误。",
    ].join("\n"),
  );

  const approvalGateHook = hook(ToolTask, {
    beforeTool: async (call: ToolHookCall, api: HookApi, context: Context) => {
      if (!ALLOWED_TOOLS.has(call.name)) {
        logger.warn("gate.blocked", { taskId: api.taskId, tool: call.name, reason: "not-in-allowlist" });
        return { block: `工具 ${call.name} 不在 Demo 白名单内，已拒绝执行。` };
      }
      if (!GATED_TOOLS.has(call.name)) return undefined;

      const key = approvalKey(call.name, call.arguments);
      const signalState = await api.readSignal(ApprovalDecisionSignal, key, context);
      if (signalState === undefined) {
        const until = await api.memo<number>(`approval.until.${key}`, api.now() + config.approvalTtlMs, context);
        const logged = await api.memo<boolean>(`approval.logged.${key}`, context);
        if (!logged) {
          await api.memo<boolean>(`approval.logged.${key}`, true, context);
          logger.info("gate.waiting", {
            taskId: api.taskId,
            tool: call.name,
            label: toolLabel(call.name),
            key,
            arguments: call.arguments,
            until,
          });
        }
        return { sleep: { signals: [ApprovalDecisionSignal.key(key)], until } };
      }
      if (signalState.kind === "expired") {
        logger.warn("gate.blocked", { taskId: api.taskId, tool: call.name, key, reason: "expired" });
        return { block: "审批等待已超时（超过 24 小时未操作），流程已停止。" };
      }
      if (!signalState.value.allow) {
        const reason = signalState.value.reason.trim() || "用户未填写原因";
        logger.info("gate.denied", { taskId: api.taskId, tool: call.name, key, reason });
        const workflowId = typeof call.arguments.workflowId === "string" ? call.arguments.workflowId : "";
        if (workflowId !== "") {
          const gate = call.name === "confirm_storyboard" ? "storyboard" : "video";
          try {
            const rejected = await approveWorkflow(workflowId, { gate, allow: false, reason }, logger);
            logger.info("gate.upstream_rejected", {
              taskId: api.taskId,
              tool: call.name,
              workflowId,
              gate,
              reason,
              upstreamStatus: rejected.status,
            });
          } catch (error) {
            logger.error("gate.upstream_reject_failed", {
              taskId: api.taskId,
              tool: call.name,
              workflowId,
              gate,
              reason,
              errorMessage: errorMessageOf(error),
            });
            return {
              block: `用户拒绝：${reason}。同步终止上游工作流失败：${errorMessageOf(error)}`,
            };
          }
        }
        return { block: `用户拒绝：${reason}` };
      }
      logger.info("gate.approved", { taskId: api.taskId, tool: call.name, key });
      return undefined;
    },
  });

  const runEndHook = hook(GenerationTask, {
    onRunEnd: (end, api) => {
      logger.info("run.ended", {
        conversationId: String(api.conversationId),
        kind: end.kind,
        reason: end.reason,
        taskId: Number(end.taskId),
        answer: end.kind === "answered" ? String(end.answer) : null,
        cut: end.kind === "answered" ? (end.cut ?? null) : null,
        detail: end.kind === "unanswered" ? (end.detail ?? null) : null,
        first: end.first === undefined ? null : String(end.first),
        last: end.last === undefined ? null : String(end.last),
      });
    },
  });

  return defineExtension({
    name: "video-agent-demo",
    sections: [demoPolicySection],
    hooks: [approvalGateHook, runEndHook],
    tools: [
      analyzeAssetsTool,
      startWorkflowTool,
      confirmStoryboardTool,
      confirmVideoGenerationTool,
      queryWorkflowsTool,
    ],
  });
}
