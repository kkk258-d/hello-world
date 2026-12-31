import { randomUUID } from "node:crypto";
import type { JsonValue } from "@earendil-works/chord/json";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type AssistantMessage,
  type FauxResponseFactory,
  type Message,
} from "@earendil-works/pi-ai";
import { config, MODEL_REF } from "./config";

type UnknownRecord = Record<string, unknown>;
type JsonObject = { [key: string]: JsonValue };
type ToolOutcomeView = {
  name: string;
  isError: boolean;
  text: string;
  details: unknown;
};
type WorkflowLite = {
  id: string;
  title: string;
  style: string;
  status: string;
  statusLabel: string;
  beatCount: number;
  compareImage: string;
  previewCount: number;
  audioCount: number;
  durationSec: number;
  width: number;
  height: number;
  sizeBytes: number;
  videoUrl: string;
  error: string;
};

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(record: UnknownRecord, key: string, fallback = ""): string {
  const value = record[key];
  return typeof value === "string" ? value : fallback;
}

function num(record: UnknownRecord, key: string, fallback = 0): number {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (block): block is { type: string; text: string } =>
        isRecord(block) && block.type === "text" && typeof block.text === "string",
    )
    .map((block) => block.text)
    .join("\n");
}

function extractUserRequirement(messages: readonly Message[]): { index: number; text: string } {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message && message.role === "user") {
      return { index, text: extractText(message.content).trim() };
    }
  }
  return { index: -1, text: "" };
}

function extractWorkflowFromDetails(details: unknown): WorkflowLite | null {
  if (!isRecord(details) || !isRecord(details.workflow)) return null;
  const workflow = details.workflow;
  const id = str(workflow, "id");
  if (!id) return null;
  const artifacts = isRecord(workflow.artifacts) ? workflow.artifacts : {};
  return {
    id,
    title: str(workflow, "title", "未命名工作流"),
    style: str(workflow, "style", "C"),
    status: str(workflow, "status", "unknown"),
    statusLabel: str(workflow, "statusLabel", str(workflow, "status", "unknown")),
    beatCount: Array.isArray(workflow.beats) ? workflow.beats.length : 0,
    compareImage: str(artifacts, "compareImage"),
    previewCount: Array.isArray(artifacts.previews) ? artifacts.previews.length : 0,
    audioCount: Array.isArray(artifacts.audio) ? artifacts.audio.length : 0,
    durationSec: num(artifacts, "durationSec"),
    width: num(artifacts, "width"),
    height: num(artifacts, "height"),
    sizeBytes: num(artifacts, "sizeBytes"),
    videoUrl: str(artifacts, "videoUrl"),
    error: str(workflow, "error"),
  };
}

function extractWorkflowListFromDetails(details: unknown): WorkflowLite[] {
  if (!isRecord(details) || !Array.isArray(details.workflows)) return [];
  const workflows: WorkflowLite[] = [];
  for (const item of details.workflows) {
    if (!isRecord(item)) continue;
    const id = str(item, "id");
    if (!id) continue;
    const artifacts = isRecord(item.artifacts) ? item.artifacts : {};
    workflows.push({
      id,
      title: str(item, "title", "未命名工作流"),
      style: str(item, "style", "C"),
      status: str(item, "status", "unknown"),
      statusLabel: str(item, "statusLabel", str(item, "status", "unknown")),
      beatCount: Array.isArray(item.beats) ? item.beats.length : 0,
      compareImage: str(artifacts, "compareImage"),
      previewCount: Array.isArray(artifacts.previews) ? artifacts.previews.length : 0,
      audioCount: Array.isArray(artifacts.audio) ? artifacts.audio.length : 0,
      durationSec: num(artifacts, "durationSec"),
      width: num(artifacts, "width"),
      height: num(artifacts, "height"),
      sizeBytes: num(artifacts, "sizeBytes"),
      videoUrl: str(artifacts, "videoUrl"),
      error: str(item, "error"),
    });
  }
  return workflows;
}

function isQueryWorkflowIntent(requirement: string): boolean {
  return /^(请)?(帮我)?(查询|查看|查)(一下)?(当前|已有|全部|最近)?(视频)?(工作流|任务)/.test(requirement);
}

function textReply(text: string): AssistantMessage {
  return fauxAssistantMessage(text, { stopReason: "stop" });
}

function toolCallReply(progressText: string, name: string, args: JsonObject): AssistantMessage {
  return fauxAssistantMessage(
    [fauxText(progressText), fauxToolCall(name, args, { id: `call_${randomUUID()}` })],
    { stopReason: "toolUse" },
  );
}

function renderQueryOutcome(outcome: ToolOutcomeView): string {
  if (outcome.isError) {
    return `查询工作流失败。\n真实错误：${outcome.text}`;
  }
  const workflows = extractWorkflowListFromDetails(outcome.details);
  if (workflows.length === 0) {
    return "查询工作流完成：当前没有工作流。";
  }
  const lines = workflows
    .map((workflow, index) => {
      const duration = workflow.durationSec ? `，${workflow.durationSec.toFixed(2)}s` : "";
      const errorText = workflow.error ? `，错误：${workflow.error}` : "";
      return `${index + 1}. ${workflow.id}｜${workflow.title}｜${workflow.statusLabel}（${workflow.status}）｜${workflow.beatCount} beat，风格 ${workflow.style}${duration}${errorText}`;
    })
    .join("\n");
  return `查询工作流完成：共 ${workflows.length} 条工作流。\n${lines}`;
}

function renderFinalSummary(
  storyboardWorkflow: WorkflowLite,
  completedWorkflow: WorkflowLite | null,
  queryOutcome: ToolOutcomeView,
): string {
  const finalWorkflow = completedWorkflow ?? storyboardWorkflow;
  const sizeMb = finalWorkflow.sizeBytes ? (finalWorkflow.sizeBytes / (1024 * 1024)).toFixed(2) : "-";
  const lines = [
    "工作流完成：已按 hf-short-video-pipeline 技能流程调用真实 API 完成视频制作（未调用百炼视频生成计费接口）。",
    `- 工作流：${finalWorkflow.title}（workflowId=${finalWorkflow.id}，${finalWorkflow.beatCount} beat，风格 ${finalWorkflow.style}）`,
    `- 确认分镜：已确认；已调用百炼 TTS 生成 ${finalWorkflow.audioCount} 段配音与程序化 BGM/音效，正式合成通过 HyperFrames check 与抽帧校验（${finalWorkflow.previewCount} 张预览）。`,
    `- 确认生成视频：已确认；本地 HyperFrames 渲染完成并通过 ffprobe 验收：${finalWorkflow.width || "-"}×${finalWorkflow.height || "-"}，时长 ${finalWorkflow.durationSec ? finalWorkflow.durationSec.toFixed(2) : "-"}s，大小 ${sizeMb} MB。`,
    `- 成片地址：${finalWorkflow.videoUrl || "未返回"}`,
  ];
  if (queryOutcome.isError) {
    lines.push(`- 查询工作流失败，真实错误：${queryOutcome.text}`);
  } else {
    const workflows = extractWorkflowListFromDetails(queryOutcome.details);
    if (workflows.length === 0) {
      lines.push("- 查询工作流：当前没有工作流。");
    } else {
      const brief = workflows
        .slice(0, 5)
        .map((workflow) => `${workflow.title || workflow.id}:${workflow.status}`)
        .join("；");
      lines.push(`- 查询工作流：当前共 ${workflows.length} 条工作流（${brief}）。`);
    }
  }
  lines.push("说明：两个确认停点均由用户在页面操作；拒绝或失败时会同步终止上游工作流并保留真实错误。");
  return lines.join("\n");
}

export function planNextMessage(messages: readonly Message[]): AssistantMessage {
  const { index: lastUserIndex, text: requirement } = extractUserRequirement(messages);
  if (lastUserIndex < 0 || requirement === "") {
    return textReply("没有收到有效的用户需求，请先输入视频创作需求或“查询工作流”。");
  }

  const outcomes: ToolOutcomeView[] = [];
  for (const message of messages.slice(lastUserIndex + 1)) {
    if (message.role === "toolResult") {
      outcomes.push({
        name: message.toolName,
        isError: message.isError,
        text: extractText(message.content).trim(),
        details: message.details,
      });
    }
  }

  const lastOutcome = (name: string): ToolOutcomeView | undefined => {
    for (let index = outcomes.length - 1; index >= 0; index -= 1) {
      if (outcomes[index]?.name === name) return outcomes[index];
    }
    return undefined;
  };

  if (isQueryWorkflowIntent(requirement)) {
    const queryOutcome = lastOutcome("query_workflows");
    if (!queryOutcome) {
      return toolCallReply("正在调用工具查询最近工作流…", "query_workflows", {});
    }
    return textReply(renderQueryOutcome(queryOutcome));
  }

  const analyzeOutcome = lastOutcome("analyze_assets");
  if (!analyzeOutcome) {
    return toolCallReply("1/5 正在调用工具分析已上传素材…", "analyze_assets", {});
  }
  if (analyzeOutcome.isError) {
    return textReply(`分析素材失败，流程已停止（未启动工作流、未调用 TTS、未渲染、未扣费）。\n真实错误：${analyzeOutcome.text}`);
  }

  const startOutcome = lastOutcome("start_workflow");
  if (!startOutcome) {
    return toolCallReply("2/5 素材分析完成，正在按技能工作流生成 6 beat 脚本与三套风格原型…", "start_workflow", {
      requirement,
      style: "C",
    });
  }
  if (startOutcome.isError) {
    return textReply(
      `启动工作流失败，流程已停止（未调用 TTS、未渲染、未扣费）。\n真实错误：${startOutcome.text}`,
    );
  }

  const storyboardWorkflow = extractWorkflowFromDetails(startOutcome.details);
  if (!storyboardWorkflow) {
    return textReply(
      `启动工作流返回异常：工具结果中缺少 workflow.id，流程已停止。\n工具输出：${startOutcome.text.slice(0, 1_000)}`,
    );
  }

  const confirmStoryboardOutcome = lastOutcome("confirm_storyboard");
  if (!confirmStoryboardOutcome) {
    return toolCallReply(
      `3/5 工作流「${storyboardWorkflow.title}」已生成 6 beat 脚本与三套风格原型（默认风格 ${storyboardWorkflow.style}），等待你在页面确认分镜。`,
      "confirm_storyboard",
      { workflowId: storyboardWorkflow.id, style: storyboardWorkflow.style },
    );
  }
  if (confirmStoryboardOutcome.isError) {
    return textReply(`分镜未确认或确认流程失败，流程已停止。\n原因：${confirmStoryboardOutcome.text}`);
  }

  const preparedWorkflow = extractWorkflowFromDetails(confirmStoryboardOutcome.details) ?? storyboardWorkflow;
  const confirmVideoOutcome = lastOutcome("confirm_video_generation");
  if (!confirmVideoOutcome) {
    return toolCallReply(
      "4/5 分镜已确认，配音与正式合成已完成，等待你在页面确认生成视频。",
      "confirm_video_generation",
      { workflowId: preparedWorkflow.id },
    );
  }
  if (confirmVideoOutcome.isError) {
    return textReply(`视频生成未完成，流程已停止。\n原因：${confirmVideoOutcome.text}`);
  }

  const completedWorkflow = extractWorkflowFromDetails(confirmVideoOutcome.details) ?? preparedWorkflow;
  const queryOutcome = lastOutcome("query_workflows");
  if (!queryOutcome) {
    return toolCallReply("5/5 成片已渲染并验收完成，正在调用工具查询工作流状态…", "query_workflows", {});
  }

  return textReply(renderFinalSummary(storyboardWorkflow, completedWorkflow, queryOutcome));
}

export function createDemoModels() {
  const faux = fauxProvider({
    provider: config.modelProvider,
    models: [{ id: config.modelId, name: "Demo Scripted Planner（本地脚本化模型，无外部请求）" }],
  });
  const models = createModels();
  models.setProvider(faux.provider);

  // 每次请求前重新挂上同一个动态工厂：它根据当前对话上下文决定下一步，绝不调用外部 LLM。
  const scripted: FauxResponseFactory = (context) => {
    faux.appendResponses([scripted]);
    return planNextMessage(context.messages);
  };
  faux.setResponses([scripted]);

  return {
    models,
    modelRef: MODEL_REF,
  };
}
