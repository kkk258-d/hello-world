import type { JsonValue } from "@earendil-works/chord/json";
import type {
  AssistantMessage,
  TextContent,
  ToolCall,
  ToolResultMessage,
  UserMessage,
} from "@earendil-works/pi-ai";
import { AssistantEntry, ToolResultEntry, UserEntry } from "@earendil-works/pi-durable";
import type { ConversationView, LiveState, ToolSlot } from "@earendil-works/pi-durable";
import { config } from "./config";
import { approvalKey, GATED_TOOLS, toolLabel } from "./tools";
import type { WorkflowInfo } from "./videoAgentClient";

type UnknownRecord = Record<string, unknown>;
type JsonObject = { [key: string]: JsonValue };

export type UiToolCall = {
  id: string;
  name: string;
  label: string;
  arguments: JsonObject;
};

export type UiMessage = {
  id: string;
  role: "user" | "assistant" | "tool";
  text: string;
  timestamp: number | null;
  toolCalls?: UiToolCall[];
  error?: string;
  tool?: {
    callId: string;
    name: string;
    label: string;
    isError: boolean;
    details: JsonValue | null;
  };
};

export type PendingApproval = {
  taskId: number;
  callId: string;
  name: string;
  label: string;
  key: string;
  arguments: JsonObject;
  workflowId: string;
};

export type FlowStage = {
  key: string;
  label: string;
  status: "pending" | "running" | "waiting" | "done" | "error";
};

export type DemoState = {
  conversationId: string;
  entriesCount: number;
  busy: boolean;
  runFailure: { reason: string; detail: string | null } | null;
  messages: UiMessage[];
  stages: FlowStage[];
  pendingApprovals: PendingApproval[];
  activeTools: Array<{ callId: string; name: string; label: string; status: string; taskId: string | null }>;
  latestWorkflow: WorkflowInfo | null;
  storyboardConfirmed: boolean;
  videoConfirmed: boolean;
  workflows: WorkflowInfo[];
  workflowsQueried: boolean;
  workflowsError: string | null;
  model: { provider: string; modelId: string; scripted: true; note: string };
  pipeline: string;
  realVideoCallsEnabled: false;
};

const STAGE_DEFS = [
  { key: "analyze_assets", label: "分析素材" },
  { key: "start_workflow", label: "启动工作流（脚本与原型）" },
  { key: "confirm_storyboard", label: "确认分镜" },
  { key: "confirm_video_generation", label: "确认生成视频" },
  { key: "query_workflows", label: "查询工作流" },
] as const;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textField(record: UnknownRecord, key: string, fallback = ""): string {
  const value = record[key];
  return typeof value === "string" ? value : fallback;
}

function extractWorkflow(value: JsonValue | null | undefined): WorkflowInfo | null {
  if (!isRecord(value)) return null;
  const id = textField(value, "id");
  if (!id) return null;
  const workflow = value as unknown as WorkflowInfo;
  return {
    ...workflow,
    beats: Array.isArray(workflow.beats) ? workflow.beats : [],
    steps: Array.isArray(workflow.steps) ? workflow.steps : [],
    artifacts: isRecord(workflow.artifacts)
      ? { ...workflow.artifacts, previews: Array.isArray(workflow.artifacts.previews) ? workflow.artifacts.previews : [] }
      : { previews: [] },
    events: Array.isArray(workflow.events) ? workflow.events : [],
    gate: workflow.gate ?? null,
    error: typeof workflow.error === "string" ? workflow.error : null,
  } as WorkflowInfo;
}

function extractWorkflowList(details: JsonValue | null): WorkflowInfo[] {
  if (!isRecord(details) || !Array.isArray(details.workflows)) return [];
  const workflows: WorkflowInfo[] = [];
  for (const item of details.workflows) {
    const workflow = extractWorkflow(item as JsonValue);
    if (workflow) workflows.push(workflow);
  }
  return workflows;
}

export function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (block): block is TextContent => isRecord(block) && block.type === "text" && typeof block.text === "string",
    )
    .map((block) => block.text)
    .join("\n");
}

function toolSlotIsParked(slot: ToolSlot): boolean {
  return slot.status === "sleeping" || slot.status === "waiting";
}

function findActiveUserIndex(view: ConversationView): number {
  for (let index = view.entries.length - 1; index >= 0; index -= 1) {
    const entry = view.entries[index];
    if (entry && UserEntry.is(entry)) return index;
  }
  return -1;
}

export function buildState(view: ConversationView, fallbackConversationId: string): DemoState {
  const entries = view.entries;
  const live = (view.docs["pi.live"] ?? {}) as unknown as LiveState;
  const messages: UiMessage[] = [];

  for (const entry of entries) {
    if (AssistantEntry.is(entry)) {
      const assistant = entry.model?.[0] as AssistantMessage | undefined;
      if (!assistant || assistant.role !== "assistant") continue;
      const text = contentToText(assistant.content);
      const toolCalls: UiToolCall[] = assistant.content
        .filter((block): block is ToolCall => block.type === "toolCall")
        .map((block) => ({
          id: block.id,
          name: block.name,
          label: toolLabel(block.name),
          arguments: isRecord(block.arguments) ? (block.arguments as JsonObject) : {},
        }));
      const error = assistant.stopReason === "error" ? assistant.errorMessage ?? "模型请求失败（未提供错误信息）" : undefined;
      if (text === "" && toolCalls.length === 0 && !error) continue;
      messages.push({
        id: String(entry.id),
        role: "assistant",
        text,
        timestamp: typeof assistant.timestamp === "number" ? assistant.timestamp : null,
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
        ...(error ? { error } : {}),
      });
    } else if (ToolResultEntry.is(entry)) {
      const result = entry.model?.[0] as ToolResultMessage | undefined;
      if (!result || result.role !== "toolResult") continue;
      messages.push({
        id: String(entry.id),
        role: "tool",
        text: contentToText(result.content),
        timestamp: typeof result.timestamp === "number" ? result.timestamp : null,
        tool: {
          callId: result.toolCallId,
          name: result.toolName,
          label: toolLabel(result.toolName),
          isError: result.isError === true,
          details: (result.details ?? null) as JsonValue,
        },
      });
    } else if (UserEntry.is(entry)) {
      const user = entry.model?.[0] as UserMessage | undefined;
      if (!user || user.role !== "user") continue;
      messages.push({
        id: String(entry.id),
        role: "user",
        text: contentToText(user.content),
        timestamp: typeof user.timestamp === "number" ? user.timestamp : null,
      });
    }
  }

  const activeStart = findActiveUserIndex(view);
  const activeEntries = activeStart >= 0 ? entries.slice(activeStart) : [];
  const callArgsByCallId = new Map<string, JsonObject>();
  const toolResults: Array<{ name: string; isError: boolean; text: string; details: JsonValue | null }> = [];

  for (const entry of activeEntries) {
    if (AssistantEntry.is(entry)) {
      const assistant = entry.model?.[0] as AssistantMessage | undefined;
      if (!assistant || assistant.role !== "assistant") continue;
      for (const block of assistant.content) {
        if (block.type === "toolCall") {
          callArgsByCallId.set(block.id, isRecord(block.arguments) ? (block.arguments as JsonObject) : {});
        }
      }
    } else if (ToolResultEntry.is(entry)) {
      const result = entry.model?.[0] as ToolResultMessage | undefined;
      if (!result || result.role !== "toolResult") continue;
      toolResults.push({
        name: result.toolName,
        isError: result.isError === true,
        text: contentToText(result.content),
        details: (result.details ?? null) as JsonValue,
      });
    }
  }

  const lastResult = (name: string) => {
    for (let index = toolResults.length - 1; index >= 0; index -= 1) {
      const result = toolResults[index];
      if (result?.name === name) return result;
    }
    return undefined;
  };

  const liveTools = Array.isArray(live.tools) ? live.tools : [];
  const stages: FlowStage[] = STAGE_DEFS.map(({ key, label }) => {
    const result = lastResult(key);
    if (result) return { key, label, status: result.isError ? "error" : "done" };
    const slot = liveTools.find((tool) => tool.name === key);
    if (slot) {
      if (toolSlotIsParked(slot)) return { key, label, status: "waiting" };
      if (slot.status === "running" || slot.status === "pending") return { key, label, status: "running" };
    }
    return { key, label, status: "pending" };
  });

  const pendingApprovals: PendingApproval[] = liveTools
    .filter((slot): slot is ToolSlot & { taskId: NonNullable<ToolSlot["taskId"]> } => {
      return toolSlotIsParked(slot) && GATED_TOOLS.has(slot.name) && typeof slot.taskId === "number";
    })
    .map((slot) => {
      const args = callArgsByCallId.get(slot.callId) ?? {};
      const workflowId = typeof args.workflowId === "string" ? args.workflowId : "";
      return {
        taskId: Number(slot.taskId),
        callId: slot.callId,
        name: slot.name,
        label: toolLabel(slot.name),
        key: approvalKey(slot.name, args),
        arguments: args,
        workflowId,
      };
    });

  let latestWorkflow: WorkflowInfo | null = null;
  let storyboardConfirmed = false;
  let videoConfirmed = false;
  let storyboardRejectedText = "";
  let videoRejectedText = "";
  for (const entry of activeEntries) {
    if (!ToolResultEntry.is(entry)) continue;
    const result = entry.model?.[0] as ToolResultMessage | undefined;
    if (!result || result.role !== "toolResult") continue;
    const details = (result.details ?? null) as JsonValue;
    if (isRecord(details) && "workflow" in details) {
      const workflow = extractWorkflow(details.workflow as JsonValue);
      if (workflow) latestWorkflow = workflow;
    }
    if (result.toolName === "confirm_storyboard") {
      if (!result.isError) storyboardConfirmed = true;
      else {
        const text = contentToText(result.content);
        if (text.includes("用户拒绝")) storyboardRejectedText = text;
      }
    }
    if (result.toolName === "confirm_video_generation") {
      if (!result.isError) videoConfirmed = true;
      else {
        const text = contentToText(result.content);
        if (text.includes("用户拒绝")) videoRejectedText = text;
      }
    }
  }
  if (latestWorkflow && storyboardRejectedText && latestWorkflow.status === "awaiting_storyboard") {
    latestWorkflow = {
      ...latestWorkflow,
      status: "rejected",
      statusLabel: "已拒绝",
      gate: null,
      error: storyboardRejectedText,
    };
  }
  if (latestWorkflow && videoRejectedText && latestWorkflow.status === "awaiting_video") {
    latestWorkflow = {
      ...latestWorkflow,
      status: "rejected",
      statusLabel: "已拒绝",
      gate: null,
      error: videoRejectedText,
    };
  }

  const queryResult = lastResult("query_workflows");
  const workflows = queryResult && !queryResult.isError ? extractWorkflowList(queryResult.details) : [];
  const workflowsError = queryResult && queryResult.isError ? queryResult.text : null;

  const runFailure = live.runFailure
    ? {
        reason: String(live.runFailure.reason ?? "unknown"),
        detail: typeof live.runFailure.detail === "string" ? live.runFailure.detail : null,
      }
    : null;

  return {
    conversationId: String(view.conversation?.id ?? fallbackConversationId),
    entriesCount: entries.length,
    busy: Boolean(live.run),
    runFailure,
    messages,
    stages,
    pendingApprovals,
    activeTools: liveTools.map((slot) => ({
      callId: slot.callId,
      name: slot.name,
      label: toolLabel(slot.name),
      status: slot.status,
      taskId: typeof slot.taskId === "number" ? String(slot.taskId) : null,
    })),
    latestWorkflow,
    storyboardConfirmed,
    videoConfirmed,
    workflows,
    workflowsQueried: queryResult !== undefined,
    workflowsError,
    model: {
      provider: config.modelProvider,
      modelId: config.modelId,
      scripted: true,
      note: "本地脚本化确定性模型（不调用外部 LLM，不产生模型费用）",
    },
    pipeline: "hf-short-video-pipeline（真实百炼文本/TTS + 本地 HyperFrames 渲染）",
    realVideoCallsEnabled: false,
  };
}
