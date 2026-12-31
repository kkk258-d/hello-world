import { computed, ref } from 'vue';
import type { RealtimeMessage } from '../composables/useRealtime';

export type VideoTaskStatus =
  | 'submitting'
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'submit_unknown'
  | 'queue_timeout'
  | 'poll_timeout';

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

export interface Storyboard {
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

export interface VideoTask {
  id: string;
  storyboardId: string;
  shotId: string;
  shotIndex: number;
  shotTitle: string;
  prompt: string;
  negativePrompt: string;
  durationSec: number;
  aspectRatio: string;
  model: string;
  provider: 'bailian';
  providerTaskId: string | null;
  requestId: string | null;
  status: VideoTaskStatus;
  progress: number;
  progressEstimated: boolean;
  videoUrl: string | null;
  videoUrlExpiresAt: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  errorSource: string | null;
  retryable: boolean;
  retryMode: 'resubmit' | 'resume' | 'confirm-risk' | null;
  attempt: number;
  pollCount: number;
  pollErrors: number;
  lastPolledAt: number | null;
  lastPollError: string | null;
  submittedAt: number | null;
  completedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface VideoConfig {
  apiKeyConfigured: boolean;
  videoModelConfigured: boolean;
  videoModel: string | null;
  textModelConfigured: boolean;
  textModel: string | null;
  apiBaseHost: string;
  pollIntervalMs: number;
  queueTimeoutMs: number;
  pollTimeoutMs: number;
  limits: {
    maxShots: number;
    promptMaxLength: number;
    negativePromptMaxLength: number;
    durationMin: number;
    durationMax: number;
    aspectRatios: AspectRatio[];
  };
}

interface ApiErrorShape {
  error?: { code?: string; message?: string };
}

function defaultVideoConfig(): VideoConfig {
  return {
    apiKeyConfigured: false,
    videoModelConfigured: false,
    videoModel: null,
    textModelConfigured: false,
    textModel: null,
    apiBaseHost: '',
    pollIntervalMs: 15000,
    queueTimeoutMs: 600000,
    pollTimeoutMs: 1500000,
    limits: {
      maxShots: 6,
      promptMaxLength: 1500,
      negativePromptMaxLength: 500,
      durationMin: 2,
      durationMax: 15,
      aspectRatios: ['16:9', '9:16', '1:1'],
    },
  };
}

export const storyboard = ref<Storyboard | null>(null);
export const videoTasks = ref<VideoTask[]>([]);
export const videoConfig = ref<VideoConfig>(defaultVideoConfig());
export const selectedShotIds = ref<string[]>([]);
export const generatingStoryboard = ref(false);
export const confirmingStoryboard = ref(false);
export const storyboardError = ref<string | null>(null);
export const taskActionError = ref<string | null>(null);
export const retryingTaskIds = ref<string[]>([]);

export const activeTaskCount = computed(
  () => videoTasks.value.filter((task) => ['submitting', 'queued', 'running'].includes(task.status)).length,
);
export const succeededTaskCount = computed(
  () => videoTasks.value.filter((task) => task.status === 'succeeded').length,
);
export const failedTaskCount = computed(
  () =>
    videoTasks.value.filter((task) =>
      ['failed', 'cancelled', 'submit_unknown', 'queue_timeout', 'poll_timeout'].includes(task.status),
    ).length,
);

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

function sortTasks(): void {
  videoTasks.value = [...videoTasks.value].sort((a, b) => {
    if (b.createdAt !== a.createdAt) {
      return b.createdAt - a.createdAt;
    }
    return a.shotIndex - b.shotIndex;
  });
}

function upsertTask(task: VideoTask): void {
  const index = videoTasks.value.findIndex((item) => item.id === task.id);
  if (index === -1) {
    videoTasks.value = [task, ...videoTasks.value];
  } else {
    const next = [...videoTasks.value];
    next[index] = task;
    videoTasks.value = next;
  }
  sortTasks();
}

function syncSelection(): void {
  const current = storyboard.value;
  if (!current) {
    selectedShotIds.value = [];
    return;
  }
  const validIds = new Set(current.shots.map((shot) => shot.id));
  const kept = selectedShotIds.value.filter((id) => validIds.has(id));
  selectedShotIds.value = current.status === 'confirmed' ? [] : kept.length > 0 ? kept : current.shots.map((shot) => shot.id);
}

export async function loadVideoConfig(): Promise<void> {
  const response = await fetch('/api/video/config');
  if (!response.ok) {
    throw new Error(await readErrorMessage(response));
  }
  videoConfig.value = (await response.json()) as VideoConfig;
}

export async function loadLatestStoryboard(): Promise<void> {
  const response = await fetch('/api/storyboards/latest');
  if (!response.ok) {
    throw new Error(await readErrorMessage(response));
  }
  const payload = (await response.json()) as { storyboard: Storyboard | null };
  const previousId = storyboard.value?.id;
  storyboard.value = payload.storyboard;
  if (payload.storyboard && payload.storyboard.id !== previousId) {
    selectedShotIds.value = payload.storyboard.shots.map((shot) => shot.id);
  }
  syncSelection();
}

export async function loadVideoTasks(): Promise<void> {
  const response = await fetch('/api/video-tasks?limit=100');
  if (!response.ok) {
    throw new Error(await readErrorMessage(response));
  }
  const payload = (await response.json()) as { tasks: VideoTask[] };
  videoTasks.value = payload.tasks;
  sortTasks();
}

export async function refreshVideo(): Promise<void> {
  const results = await Promise.allSettled([loadVideoConfig(), loadLatestStoryboard(), loadVideoTasks()]);
  if (results.some((result) => result.status === 'rejected')) {
    storyboardError.value = '加载分镜/视频任务失败：无法连接后端服务，请检查网络或服务是否启动';
    return;
  }
  storyboardError.value = null;
}

export async function generateStoryboard(requirement: string): Promise<boolean> {
  const text = requirement.trim();
  if (!text || generatingStoryboard.value) {
    return false;
  }
  generatingStoryboard.value = true;
  storyboardError.value = null;
  try {
    const response = await fetch('/api/storyboards/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requirement: text }),
    });
    if (!response.ok) {
      storyboardError.value = await readErrorMessage(response);
      return false;
    }
    const payload = (await response.json()) as { storyboard: Storyboard };
    storyboard.value = payload.storyboard;
    selectedShotIds.value = payload.storyboard.shots.map((shot) => shot.id);
    return true;
  } catch {
    storyboardError.value = '生成分镜失败：无法连接后端服务，请检查网络或服务是否启动';
    return false;
  } finally {
    generatingStoryboard.value = false;
  }
}

export function toggleShotSelected(shotId: string): void {
  const selected = selectedShotIds.value;
  if (selected.includes(shotId)) {
    selectedShotIds.value = selected.filter((id) => id !== shotId);
  } else {
    selectedShotIds.value = [...selected, shotId];
  }
}

export async function confirmStoryboard(): Promise<boolean> {
  const current = storyboard.value;
  if (!current || current.status !== 'draft' || confirmingStoryboard.value) {
    return false;
  }
  if (selectedShotIds.value.length === 0) {
    storyboardError.value = '请至少勾选一个要生成视频的分镜';
    return false;
  }
  confirmingStoryboard.value = true;
  storyboardError.value = null;
  taskActionError.value = null;
  try {
    const response = await fetch(`/api/storyboards/${encodeURIComponent(current.id)}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shotIds: selectedShotIds.value,
        shots: current.shots.map((shot) => ({
          id: shot.id,
          prompt: shot.prompt,
          negativePrompt: shot.negativePrompt,
          durationSec: shot.durationSec,
          aspectRatio: shot.aspectRatio,
        })),
      }),
    });
    if (!response.ok) {
      storyboardError.value = await readErrorMessage(response);
      return false;
    }
    const payload = (await response.json()) as { storyboard: Storyboard; tasks: VideoTask[] };
    storyboard.value = payload.storyboard;
    selectedShotIds.value = [];
    payload.tasks.forEach((task) => upsertTask(task));
    return true;
  } catch {
    storyboardError.value = '确认分镜失败：无法连接后端服务，请检查网络或服务是否启动';
    return false;
  } finally {
    confirmingStoryboard.value = false;
  }
}

export async function retryVideoTask(task: VideoTask): Promise<boolean> {
  if (!task.retryable || retryingTaskIds.value.includes(task.id)) {
    return false;
  }
  if (task.retryMode === 'confirm-risk') {
    const confirmed = window.confirm(
      '上次提交结果未知，百炼可能已经创建任务并开始计费。\n再次提交可能产生重复扣费，确认继续重试吗？',
    );
    if (!confirmed) {
      return false;
    }
  }
  retryingTaskIds.value = [...retryingTaskIds.value, task.id];
  taskActionError.value = null;
  try {
    const response = await fetch(`/api/video-tasks/${encodeURIComponent(task.id)}/retry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmDuplicateRisk: task.retryMode === 'confirm-risk' }),
    });
    if (!response.ok) {
      taskActionError.value = await readErrorMessage(response);
      return false;
    }
    const payload = (await response.json()) as { task: VideoTask };
    upsertTask(payload.task);
    return true;
  } catch {
    taskActionError.value = '重试失败：无法连接后端服务，请检查网络或服务是否启动';
    return false;
  } finally {
    retryingTaskIds.value = retryingTaskIds.value.filter((id) => id !== task.id);
  }
}

export function handleVideoRealtimeEvent(event: RealtimeMessage): void {
  if (event.type !== 'video.task.updated') {
    return;
  }
  const task = event.task as VideoTask | undefined;
  if (!task || typeof task.id !== 'string') {
    return;
  }
  upsertTask(task);
}
