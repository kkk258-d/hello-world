import { computed, ref } from 'vue';
import type { RealtimeMessage } from '../composables/useRealtime';

export type WorkflowStatus =
  | 'queued'
  | 'running'
  | 'awaiting_storyboard'
  | 'awaiting_video'
  | 'rendering'
  | 'completed'
  | 'failed'
  | 'rejected';

export type WorkflowStepStatus = 'pending' | 'running' | 'done' | 'waiting' | 'failed' | 'skipped';
export type WorkflowStyle = 'A' | 'B' | 'C';

export interface WorkflowBeat {
  index: number;
  role: string;
  label: string;
  text: string;
  visual: string;
  instruction: string;
  audioDuration?: number;
  voiceStart?: number;
  start?: number;
  duration?: number;
}

export interface WorkflowStep {
  key: string;
  title: string;
  status: WorkflowStepStatus;
  detail?: string;
  startedAt?: number;
  finishedAt?: number;
}

export interface WorkflowArtifacts {
  compareImage?: string;
  previews?: string[];
  videoUrl?: string;
  durationSec?: number;
  width?: number;
  height?: number;
  sizeBytes?: number;
  audio?: Array<{ index: number; file: string; duration: number }>;
}

export interface WorkflowEvent {
  time: number;
  event: string;
  message: string;
  detail?: unknown;
}

export interface WorkflowGateInfo {
  gate: 'storyboard' | 'video';
  title: string;
  description: string;
  styleOptions?: WorkflowStyle[];
  defaultStyle?: WorkflowStyle;
}

export interface WorkflowDto {
  id: string;
  requirement: string;
  status: WorkflowStatus;
  statusLabel: string;
  currentStep: string;
  title: string;
  style: WorkflowStyle;
  beats: WorkflowBeat[];
  steps: WorkflowStep[];
  artifacts: WorkflowArtifacts;
  events: WorkflowEvent[];
  gate: WorkflowGateInfo | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface WorkflowDecision {
  gate: 'storyboard' | 'video';
  allow: boolean;
  style?: WorkflowStyle;
  reason?: string;
}

interface ApiErrorShape {
  error?: { code?: string; message?: string };
}

const ACTIVE_STATUSES: WorkflowStatus[] = ['queued', 'running', 'rendering'];
export const ACTIVE_WORKFLOW_STATUSES = ACTIVE_STATUSES;

export const workflows = ref<WorkflowDto[]>([]);
export const currentWorkflowId = ref('');
export const workflowError = ref<string | null>(null);
export const workflowLoading = ref(false);
export const workflowStarting = ref(false);
export const workflowApproving = ref(false);

export const currentWorkflow = computed(
  () => workflows.value.find((item) => item.id === currentWorkflowId.value) ?? null,
);

export const currentWorkflowActive = computed(() => {
  const workflow = currentWorkflow.value;
  return workflow ? ACTIVE_STATUSES.includes(workflow.status) : false;
});

async function readErrorMessage(response: Response): Promise<string> {
  try {
    const payload = (await response.json()) as ApiErrorShape;
    if (payload.error?.message) {
      return payload.error.message;
    }
  } catch {
    // 响应不是 JSON，使用默认提示
  }
  return `请求失败（HTTP ${response.status}）`;
}

function upsertWorkflow(incoming: WorkflowDto): void {
  const index = workflows.value.findIndex((item) => item.id === incoming.id);
  if (index === -1) {
    workflows.value = [incoming, ...workflows.value].sort((a, b) => b.createdAt - a.createdAt);
  } else {
    workflows.value.splice(index, 1, incoming);
  }
}

export async function refreshWorkflows(): Promise<void> {
  workflowLoading.value = true;
  try {
    const response = await fetch('/api/workflows?limit=30');
    if (!response.ok) {
      workflowError.value = await readErrorMessage(response);
      return;
    }
    const payload = (await response.json()) as { workflows: WorkflowDto[] };
    workflows.value = payload.workflows;
    if (currentWorkflowId.value && !workflows.value.some((item) => item.id === currentWorkflowId.value)) {
      currentWorkflowId.value = '';
    }
    if (!currentWorkflowId.value && workflows.value.length > 0) {
      const preferred =
        workflows.value.find((item) => item.status === 'awaiting_storyboard' || item.status === 'awaiting_video') ??
        workflows.value[0];
      currentWorkflowId.value = preferred.id;
    }
    workflowError.value = null;
  } catch {
    workflowError.value = '加载工作流失败：无法连接后端服务，请检查网络或服务是否启动';
  } finally {
    workflowLoading.value = false;
  }
}

export async function loadWorkflow(id: string): Promise<void> {
  try {
    const response = await fetch(`/api/workflows/${encodeURIComponent(id)}`);
    if (!response.ok) {
      workflowError.value = await readErrorMessage(response);
      return;
    }
    const payload = (await response.json()) as { workflow: WorkflowDto };
    upsertWorkflow(payload.workflow);
  } catch {
    workflowError.value = '刷新工作流失败：无法连接后端服务';
  }
}

export function selectWorkflow(id: string): void {
  currentWorkflowId.value = id;
  workflowError.value = null;
  if (id && !workflows.value.some((item) => item.id === id)) {
    void loadWorkflow(id);
  }
}

export async function startWorkflow(requirement: string, style: WorkflowStyle = 'C'): Promise<boolean> {
  const text = requirement.trim();
  if (!text || workflowStarting.value) {
    return false;
  }
  workflowStarting.value = true;
  workflowError.value = null;
  try {
    const response = await fetch('/api/workflows', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requirement: text, style }),
    });
    if (!response.ok) {
      workflowError.value = await readErrorMessage(response);
      return false;
    }
    const payload = (await response.json()) as { workflow: WorkflowDto };
    upsertWorkflow(payload.workflow);
    currentWorkflowId.value = payload.workflow.id;
    return true;
  } catch {
    workflowError.value = '发起工作流失败：无法连接后端服务，请检查网络或服务是否启动';
    return false;
  } finally {
    workflowStarting.value = false;
  }
}

export async function decideWorkflow(id: string, decision: WorkflowDecision): Promise<boolean> {
  if (workflowApproving.value) {
    return false;
  }
  workflowApproving.value = true;
  workflowError.value = null;
  try {
    const response = await fetch(`/api/workflows/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(decision),
    });
    if (!response.ok) {
      workflowError.value = await readErrorMessage(response);
      return false;
    }
    const payload = (await response.json()) as { workflow: WorkflowDto };
    upsertWorkflow(payload.workflow);
    return true;
  } catch {
    workflowError.value = '提交确认失败：无法连接后端服务，请稍后重试';
    return false;
  } finally {
    workflowApproving.value = false;
  }
}

export function handleWorkflowRealtimeEvent(event: RealtimeMessage): void {
  if (event.type === 'workflow.updated') {
    const workflow = event.workflow as WorkflowDto | undefined;
    if (workflow && typeof workflow.id === 'string') {
      upsertWorkflow(workflow);
    }
  }
}
