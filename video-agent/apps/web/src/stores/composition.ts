import { computed, ref } from 'vue';
import type { RealtimeMessage } from '../composables/useRealtime';
import type { AspectRatio } from './video';

export type CompositionStatus = 'queued' | 'processing' | 'succeeded' | 'failed';
export type CompositionPhase = 'queued' | 'downloading' | 'composing' | 'finalizing' | 'done';

export interface CompositionShot {
  taskId: string;
  shotId: string;
  shotIndex: number;
  shotTitle: string;
  subtitle: string;
  videoUrl: string;
}

export interface Composition {
  id: string;
  storyboardId: string;
  storyboardTitle: string;
  status: CompositionStatus;
  phase: CompositionPhase;
  progress: number;
  aspectRatio: AspectRatio;
  width: number;
  height: number;
  subtitlesEnabled: boolean;
  transition: 'fade' | 'none';
  musicAssetId: string | null;
  musicName: string | null;
  allowPartial: boolean;
  shots: CompositionShot[];
  durationSec: number | null;
  fileSize: number | null;
  fileUrl: string | null;
  downloadUrl: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  logTail: string | null;
  retryable: boolean;
  createdAt: number;
  updatedAt: number;
  startedAt: number | null;
  completedAt: number | null;
}

export interface CompositionMeta {
  ffmpegAvailable: boolean;
  ffmpegVersion: string | null;
  ffprobeAvailable: boolean;
  ffprobeVersion: string | null;
  ffmpegPath: string;
  ffprobePath: string;
  subtitleFont: string;
  timeoutMs: number;
  limits: {
    aspectRatios: AspectRatio[];
    transitions: Array<'fade' | 'none'>;
    resolutions: Record<string, string>;
  };
}

interface ApiErrorShape {
  error?: { code?: string; message?: string };
}

function defaultMeta(): CompositionMeta {
  return {
    ffmpegAvailable: false,
    ffmpegVersion: null,
    ffprobeAvailable: false,
    ffprobeVersion: null,
    ffmpegPath: 'ffmpeg',
    ffprobePath: 'ffprobe',
    subtitleFont: 'Microsoft YaHei',
    timeoutMs: 600000,
    limits: {
      aspectRatios: ['16:9', '9:16', '1:1'],
      transitions: ['fade', 'none'],
      resolutions: { '16:9': '1280×720', '9:16': '720×1280', '1:1': '960×960' },
    },
  };
}

export const compositions = ref<Composition[]>([]);
export const compositionMeta = ref<CompositionMeta>(defaultMeta());
export const compositionError = ref<string | null>(null);
export const creatingComposition = ref(false);
export const retryingCompositionIds = ref<string[]>([]);

// 合成选项
export const compositionSubtitles = ref(true);
export const compositionTransition = ref<'fade' | 'none'>('fade');
export const compositionMusicId = ref('');
export const compositionAspectRatio = ref<AspectRatio | ''>('');
export const compositionAllowPartial = ref(false);

export const activeComposition = computed(
  () => compositions.value.find((item) => item.status === 'queued' || item.status === 'processing') ?? null,
);

async function readErrorMessage(response: Response): Promise<string> {
  try {
    const payload = (await response.json()) as ApiErrorShape;
    if (payload.error?.message) {
      return payload.error.message;
    }
  } catch {
    // 非 JSON 响应
  }
  return `请求失败（HTTP ${response.status}）`;
}

function sortCompositions(): void {
  compositions.value = [...compositions.value].sort((a, b) => b.createdAt - a.createdAt);
}

function upsertComposition(composition: Composition): void {
  const index = compositions.value.findIndex((item) => item.id === composition.id);
  if (index === -1) {
    compositions.value = [composition, ...compositions.value];
  } else {
    const next = [...compositions.value];
    next[index] = composition;
    compositions.value = next;
  }
  sortCompositions();
}

export async function loadCompositionMeta(): Promise<void> {
  const response = await fetch('/api/compositions/meta');
  if (!response.ok) {
    throw new Error(await readErrorMessage(response));
  }
  compositionMeta.value = (await response.json()) as CompositionMeta;
}

export async function loadCompositions(): Promise<void> {
  const response = await fetch('/api/compositions?limit=30');
  if (!response.ok) {
    throw new Error(await readErrorMessage(response));
  }
  const payload = (await response.json()) as { compositions: Composition[] };
  compositions.value = payload.compositions;
  sortCompositions();
}

export async function refreshComposition(): Promise<void> {
  const results = await Promise.allSettled([loadCompositionMeta(), loadCompositions()]);
  if (results.some((result) => result.status === 'rejected')) {
    compositionError.value = '加载合成任务失败：无法连接后端服务，请检查网络或服务是否启动';
    return;
  }
  compositionError.value = null;
}

export async function createCompositionForStoryboard(storyboardId: string): Promise<boolean> {
  if (creatingComposition.value) {
    return false;
  }
  creatingComposition.value = true;
  compositionError.value = null;
  try {
    const body: Record<string, unknown> = {
      subtitles: compositionSubtitles.value,
      transition: compositionTransition.value,
      allowPartial: compositionAllowPartial.value,
      musicAssetId: compositionMusicId.value || null,
    };
    if (compositionAspectRatio.value) {
      body.aspectRatio = compositionAspectRatio.value;
    }
    const response = await fetch(`/api/storyboards/${encodeURIComponent(storyboardId)}/compositions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      compositionError.value = await readErrorMessage(response);
      return false;
    }
    const payload = (await response.json()) as { composition: Composition };
    upsertComposition(payload.composition);
    return true;
  } catch {
    compositionError.value = '创建合成任务失败：无法连接后端服务，请检查网络或服务是否启动';
    return false;
  } finally {
    creatingComposition.value = false;
  }
}

export async function retryCompositionById(id: string): Promise<boolean> {
  if (retryingCompositionIds.value.includes(id)) {
    return false;
  }
  retryingCompositionIds.value = [...retryingCompositionIds.value, id];
  compositionError.value = null;
  try {
    const response = await fetch(`/api/compositions/${encodeURIComponent(id)}/retry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (!response.ok) {
      compositionError.value = await readErrorMessage(response);
      return false;
    }
    const payload = (await response.json()) as { composition: Composition };
    upsertComposition(payload.composition);
    return true;
  } catch {
    compositionError.value = '重新合成失败：无法连接后端服务，请检查网络或服务是否启动';
    return false;
  } finally {
    retryingCompositionIds.value = retryingCompositionIds.value.filter((item) => item !== id);
  }
}

export function handleCompositionRealtimeEvent(event: RealtimeMessage): void {
  if (event.type !== 'composition.updated') {
    return;
  }
  const composition = event.composition as Composition | undefined;
  if (!composition || typeof composition.id !== 'string') {
    return;
  }
  upsertComposition(composition);
}
