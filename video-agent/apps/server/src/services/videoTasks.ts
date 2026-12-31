import { randomUUID } from 'node:crypto';
import { config } from '../config';
import { db } from '../db';
import { ApiError } from '../errors';
import { broadcastEvent } from '../realtime';
import {
  VideoProviderError,
  cancelBailianVideoTask,
  createBailianVideoTask,
  fetchBailianVideoTask,
} from './bailianVideo';
import {
  getStoryboardRow,
  normalizeShots,
  parseShots,
  serializeStoryboard,
  type StoryboardDto,
  type StoryboardRow,
} from './storyboard';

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

export interface VideoTaskRow {
  id: string;
  storyboard_id: string;
  shot_id: string;
  shot_index: number;
  shot_title: string;
  prompt: string;
  negative_prompt: string;
  duration_sec: number;
  aspect_ratio: string;
  model: string;
  provider: string;
  provider_task_id: string | null;
  request_id: string | null;
  status: VideoTaskStatus;
  progress: number;
  video_url: string | null;
  error_code: string | null;
  error_message: string | null;
  error_source: string | null;
  attempt: number;
  idempotency_key: string;
  poll_count: number;
  poll_errors: number;
  last_polled_at: number | null;
  last_poll_error: string | null;
  submitted_at: number | null;
  completed_at: number | null;
  usage_json: string | null;
  created_at: number;
  updated_at: number;
}

export interface VideoTaskDto {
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
  progressEstimated: true;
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

const ACTIVE_STATUSES: VideoTaskStatus[] = ['submitting', 'queued', 'running'];
const TASK_ID_VALID_MS = 24 * 60 * 60 * 1000;
const VIDEO_URL_VALID_MS = 24 * 60 * 60 * 1000;

function formatWait(ms: number): string {
  if (ms < 60_000) {
    return `${Math.max(1, Math.round(ms / 1000))} 秒`;
  }
  return `${Math.round((ms / 60_000) * 10) / 10} 分钟`;
}

function computeRetry(row: VideoTaskRow): { retryable: boolean; retryMode: VideoTaskDto['retryMode'] } {
  if (ACTIVE_STATUSES.includes(row.status) || row.status === 'succeeded') {
    return { retryable: false, retryMode: null };
  }
  if (row.status === 'submit_unknown') {
    return { retryable: true, retryMode: 'confirm-risk' };
  }
  if (row.status === 'poll_timeout') {
    return { retryable: true, retryMode: row.provider_task_id ? 'resume' : 'resubmit' };
  }
  if (row.status === 'queue_timeout') {
    if (row.error_code === 'QUEUE_TIMEOUT_CANCELED') {
      return { retryable: true, retryMode: 'resubmit' };
    }
    return { retryable: true, retryMode: row.provider_task_id ? 'resume' : 'resubmit' };
  }
  return { retryable: true, retryMode: 'resubmit' };
}

export function serializeVideoTask(row: VideoTaskRow): VideoTaskDto {
  const retry = computeRetry(row);
  return {
    id: row.id,
    storyboardId: row.storyboard_id,
    shotId: row.shot_id,
    shotIndex: row.shot_index,
    shotTitle: row.shot_title,
    prompt: row.prompt,
    negativePrompt: row.negative_prompt,
    durationSec: row.duration_sec,
    aspectRatio: row.aspect_ratio,
    model: row.model,
    provider: 'bailian',
    providerTaskId: row.provider_task_id,
    requestId: row.request_id,
    status: row.status,
    progress: row.progress,
    progressEstimated: true,
    videoUrl: row.video_url,
    videoUrlExpiresAt:
      row.status === 'succeeded' && row.completed_at ? row.completed_at + VIDEO_URL_VALID_MS : null,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    errorSource: row.error_source,
    retryable: retry.retryable,
    retryMode: retry.retryMode,
    attempt: row.attempt,
    pollCount: row.poll_count,
    pollErrors: row.poll_errors,
    lastPolledAt: row.last_polled_at,
    lastPollError: row.last_poll_error,
    submittedAt: row.submitted_at,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function getVideoTaskRow(id: string): VideoTaskRow | undefined {
  return db.prepare('SELECT * FROM video_tasks WHERE id = ?').get(id) as VideoTaskRow | undefined;
}

function listVideoTaskRowsByStoryboard(storyboardId: string): VideoTaskRow[] {
  return db
    .prepare('SELECT * FROM video_tasks WHERE storyboard_id = ? ORDER BY shot_index ASC, created_at ASC')
    .all(storyboardId) as unknown as VideoTaskRow[];
}

export function listVideoTasks(options: { storyboardId?: string; limit?: number } = {}): VideoTaskDto[] {
  const limit = Math.min(200, Math.max(1, options.limit ?? 100));
  const rows = options.storyboardId
    ? (db
        .prepare('SELECT * FROM video_tasks WHERE storyboard_id = ? ORDER BY created_at DESC, shot_index ASC LIMIT ?')
        .all(options.storyboardId, limit) as unknown as VideoTaskRow[])
    : (db
        .prepare('SELECT * FROM video_tasks ORDER BY created_at DESC, shot_index ASC LIMIT ?')
        .all(limit) as unknown as VideoTaskRow[]);
  return rows.map(serializeVideoTask);
}

function broadcastTask(row: VideoTaskRow): void {
  broadcastEvent({
    type: 'video.task.updated',
    task: serializeVideoTask(row),
    time: new Date().toISOString(),
  });
}

type TaskPatch = Partial<
  Record<
    | 'status'
    | 'progress'
    | 'video_url'
    | 'error_code'
    | 'error_message'
    | 'error_source'
    | 'model'
    | 'provider_task_id'
    | 'request_id'
    | 'attempt'
    | 'poll_count'
    | 'poll_errors'
    | 'last_polled_at'
    | 'last_poll_error'
    | 'submitted_at'
    | 'completed_at'
    | 'usage_json',
    string | number | null
  >
>;

function updateTaskFields(id: string, patch: TaskPatch): void {
  const keys = Object.keys(patch) as Array<keyof TaskPatch>;
  if (keys.length === 0) {
    return;
  }
  const assignments = [...keys.map((key) => `${key} = ?`), 'updated_at = ?'];
  const values = keys.map((key) => patch[key] ?? null);
  db.prepare(`UPDATE video_tasks SET ${assignments.join(', ')} WHERE id = ?`).run(
    ...values,
    Date.now(),
    id,
  );
}

function refreshAndBroadcast(id: string): VideoTaskRow | undefined {
  const row = getVideoTaskRow(id);
  if (row) {
    broadcastTask(row);
  }
  return row;
}

function estimateQueuedProgress(elapsedMs: number): number {
  const ratio = Math.min(1, Math.max(0, elapsedMs / config.video.queueTimeoutMs));
  return Math.min(30, 5 + Math.floor(ratio * 25));
}

function estimateRunningProgress(elapsedMs: number): number {
  const ratio = Math.min(1, Math.max(0, elapsedMs / config.video.pollTimeoutMs));
  return Math.min(85, 40 + Math.floor(ratio * 45));
}

const submittingIds = new Set<string>();

async function submitVideoTask(taskId: string): Promise<void> {
  if (submittingIds.has(taskId)) {
    return;
  }
  const row = getVideoTaskRow(taskId);
  if (!row || row.status !== 'submitting') {
    return;
  }
  submittingIds.add(taskId);
  try {
    if (!config.bailian.videoModel) {
      updateTaskFields(taskId, {
        status: 'failed',
        error_code: 'VIDEO_MODEL_NOT_CONFIGURED',
        error_message: '未配置 BAILIAN_VIDEO_MODEL，请在 .env 中填写百炼视频模型名称（如 wan2.6-t2v 或 vidu/viduq3-turbo_text2video）后重试',
        error_source: 'local',
        completed_at: Date.now(),
      });
      refreshAndBroadcast(taskId);
      return;
    }
    if (!config.bailian.apiKey) {
      updateTaskFields(taskId, {
        status: 'failed',
        error_code: 'VIDEO_API_KEY_NOT_CONFIGURED',
        error_message: '未配置 BAILIAN_API_KEY，请在 .env 中填写百炼 API Key 后重试',
        error_source: 'local',
        completed_at: Date.now(),
      });
      refreshAndBroadcast(taskId);
      return;
    }

    const model = config.bailian.videoModel;
    if (row.model !== model) {
      updateTaskFields(taskId, { model });
    }

    try {
      const result = await createBailianVideoTask({
        model,
        prompt: row.prompt,
        negativePrompt: row.negative_prompt,
        durationSec: row.duration_sec,
        aspectRatio: row.aspect_ratio,
      });
      const now = Date.now();
      updateTaskFields(taskId, {
        status: 'queued',
        model,
        provider_task_id: result.taskId,
        request_id: result.requestId,
        submitted_at: now,
        progress: 5,
        error_code: null,
        error_message: null,
        error_source: null,
        poll_count: 0,
        poll_errors: 0,
        last_polled_at: null,
        last_poll_error: null,
        completed_at: null,
      });
      refreshAndBroadcast(taskId);
    } catch (error) {
      const providerError =
        error instanceof VideoProviderError
          ? error
          : new VideoProviderError(`创建视频任务出现未知错误：${error instanceof Error ? error.message : String(error)}`, {
              kind: 'network',
              ambiguous: true,
            });
      const now = Date.now();
      const errorSource =
        providerError.kind === 'config'
          ? 'local'
          : providerError.kind === 'timeout'
            ? 'timeout'
            : providerError.kind === 'network'
              ? 'network'
              : 'api';
      if (providerError.ambiguous) {
        updateTaskFields(taskId, {
          status: 'submit_unknown',
          model,
          request_id: providerError.requestId ?? null,
          error_code:
            providerError.code ??
            (providerError.kind === 'timeout'
              ? 'CREATE_TIMEOUT'
              : providerError.kind === 'network'
                ? 'CREATE_NETWORK_ERROR'
                : 'CREATE_RESULT_UNKNOWN'),
          error_message: `${providerError.message}。该请求可能已在百炼创建任务，为避免重复扣费不会自动重试；请先在百炼控制台核实，再手动重试。`,
          error_source: errorSource,
          completed_at: now,
        });
      } else {
        updateTaskFields(taskId, {
          status: 'failed',
          model,
          request_id: providerError.requestId ?? null,
          error_code: providerError.code ?? 'CREATE_FAILED',
          error_message: providerError.message,
          error_source: errorSource,
          completed_at: now,
        });
      }
      refreshAndBroadcast(taskId);
    }
  } catch (error) {
    // 兜底：任何未预期异常都不能让任务停留在 submitting
    updateTaskFields(taskId, {
      status: 'submit_unknown',
      error_code: 'SUBMIT_INTERNAL_ERROR',
      error_message: `提交任务时发生内部错误：${error instanceof Error ? error.message : String(error)}。无法确认百炼是否已创建任务，为避免重复扣费不会自动重试。`,
      error_source: 'local',
      completed_at: Date.now(),
    });
    refreshAndBroadcast(taskId);
  } finally {
    submittingIds.delete(taskId);
  }
}

async function submitTasksSequentially(taskIds: string[]): Promise<void> {
  for (const taskId of taskIds) {
    await submitVideoTask(taskId);
  }
}

export interface ConfirmStoryboardResult {
  storyboard: StoryboardDto;
  tasks: VideoTaskDto[];
  createdTaskIds: string[];
  alreadyConfirmed: boolean;
}

export function confirmStoryboard(params: {
  storyboardId: string;
  shotIds: unknown;
  shotEdits?: unknown;
}): ConfirmStoryboardResult {
  const existingRow = getStoryboardRow(params.storyboardId);
  if (!existingRow) {
    throw new ApiError(404, 'STORYBOARD_NOT_FOUND', '分镜方案不存在');
  }
  if (existingRow.status === 'confirmed') {
    const rows = listVideoTaskRowsByStoryboard(params.storyboardId);
    return {
      storyboard: serializeStoryboard(existingRow),
      tasks: rows.map(serializeVideoTask),
      createdTaskIds: [],
      alreadyConfirmed: true,
    };
  }

  const currentShots = parseShots(existingRow.shots_json);
  if (currentShots.length === 0) {
    throw new ApiError(400, 'STORYBOARD_EMPTY', '分镜方案为空，请重新生成分镜');
  }

  let mergedShots = currentShots;
  if (params.shotEdits !== undefined) {
    if (!Array.isArray(params.shotEdits)) {
      throw new ApiError(400, 'INVALID_SHOTS', '分镜编辑数据格式错误');
    }
    const editById = new Map<string, Record<string, unknown>>();
    for (const item of params.shotEdits) {
      if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).id === 'string') {
        editById.set((item as Record<string, unknown>).id as string, item as Record<string, unknown>);
      }
    }
    const mergedRaw = currentShots.map((shot) => {
      const edit = editById.get(shot.id);
      if (!edit) {
        return shot;
      }
      const prompt = typeof edit.prompt === 'string' ? edit.prompt.trim() : '';
      if (!prompt) {
        throw new ApiError(400, 'EMPTY_SHOT_PROMPT', `分镜 ${shot.index} 的提示词不能为空`);
      }
      if (prompt.length > 1500) {
        throw new ApiError(400, 'PROMPT_TOO_LONG', `分镜 ${shot.index} 的提示词不能超过 1500 字`);
      }
      const negativePrompt =
        typeof edit.negativePrompt === 'string' ? edit.negativePrompt.trim() : shot.negativePrompt;
      if (negativePrompt.length > 500) {
        throw new ApiError(400, 'NEGATIVE_PROMPT_TOO_LONG', `分镜 ${shot.index} 的反向提示词不能超过 500 字`);
      }
      return {
        ...shot,
        prompt,
        negativePrompt,
        durationSec: edit.durationSec ?? shot.durationSec,
        aspectRatio: edit.aspectRatio ?? shot.aspectRatio,
      };
    });
    mergedShots = normalizeShots(mergedRaw, { keepIds: true });
    if (mergedShots.length !== currentShots.length) {
      throw new ApiError(400, 'INVALID_SHOTS', '分镜数据不完整，请刷新后重试');
    }
  }

  const shotIdSet = new Set(mergedShots.map((shot) => shot.id));
  const requestedIds = Array.isArray(params.shotIds) ? params.shotIds : [];
  const uniqueIds: string[] = [];
  for (const id of requestedIds) {
    if (typeof id === 'string' && shotIdSet.has(id) && !uniqueIds.includes(id)) {
      uniqueIds.push(id);
    }
  }
  if (uniqueIds.length === 0) {
    throw new ApiError(400, 'NO_SHOTS_SELECTED', '请至少选择一个要生成视频的分镜');
  }
  const selectedShots = mergedShots.filter((shot) => uniqueIds.includes(shot.id));

  const now = Date.now();
  const model = config.bailian.videoModel || '';
  const createdTaskIds: string[] = [];
  const insertTask = db.prepare(
    `INSERT OR IGNORE INTO video_tasks
      (id, storyboard_id, shot_id, shot_index, shot_title, prompt, negative_prompt, duration_sec, aspect_ratio, model, provider, status, progress, attempt, idempotency_key, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'bailian', 'submitting', 0, 1, ?, ?, ?)`,
  );

  db.exec('BEGIN IMMEDIATE');
  try {
    const current = getStoryboardRow(params.storyboardId);
    if (!current) {
      db.exec('ROLLBACK');
      throw new ApiError(404, 'STORYBOARD_NOT_FOUND', '分镜方案不存在');
    }
    if (current.status === 'confirmed') {
      db.exec('ROLLBACK');
      const rows = listVideoTaskRowsByStoryboard(params.storyboardId);
      return {
        storyboard: serializeStoryboard(current),
        tasks: rows.map(serializeVideoTask),
        createdTaskIds: [],
        alreadyConfirmed: true,
      };
    }
    db.prepare("UPDATE storyboards SET shots_json = ?, status = 'confirmed', updated_at = ? WHERE id = ? AND status = 'draft'").run(
      JSON.stringify(mergedShots),
      now,
      params.storyboardId,
    );
    for (const shot of selectedShots) {
      const taskId = randomUUID();
      const result = insertTask.run(
        taskId,
        params.storyboardId,
        shot.id,
        shot.index,
        shot.title,
        shot.prompt,
        shot.negativePrompt,
        shot.durationSec,
        shot.aspectRatio,
        model,
        `${params.storyboardId}:${shot.id}`,
        now,
        now,
      );
      if (Number(result.changes) > 0) {
        createdTaskIds.push(taskId);
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // 事务可能已回滚
    }
    if (error instanceof ApiError) {
      throw error;
    }
    throw new ApiError(500, 'DB_WRITE_FAILED', '保存视频任务失败，请稍后重试');
  }

  const storyboardRow = getStoryboardRow(params.storyboardId) as StoryboardRow;
  const rows = listVideoTaskRowsByStoryboard(params.storyboardId);
  for (const taskId of createdTaskIds) {
    const row = getVideoTaskRow(taskId);
    if (row) {
      broadcastTask(row);
    }
  }
  if (createdTaskIds.length > 0) {
    void submitTasksSequentially(createdTaskIds);
  }
  return {
    storyboard: serializeStoryboard(storyboardRow),
    tasks: rows.map(serializeVideoTask),
    createdTaskIds,
    alreadyConfirmed: false,
  };
}

export async function retryVideoTask(
  taskId: string,
  options: { confirmDuplicateRisk?: boolean } = {},
): Promise<{ task: VideoTaskDto; action: 'resumed' | 'resubmitted' }> {
  const row = getVideoTaskRow(taskId);
  if (!row) {
    throw new ApiError(404, 'TASK_NOT_FOUND', '视频任务不存在');
  }
  if (row.status === 'succeeded') {
    throw new ApiError(409, 'TASK_ALREADY_SUCCEEDED', '任务已成功，无需重试');
  }
  if (ACTIVE_STATUSES.includes(row.status)) {
    throw new ApiError(409, 'TASK_IN_PROGRESS', '任务正在处理中，请勿重复提交');
  }

  const now = Date.now();
  const providerAge = row.submitted_at ? now - row.submitted_at : Number.POSITIVE_INFINITY;
  const canResume =
    Boolean(row.provider_task_id) &&
    providerAge < TASK_ID_VALID_MS &&
    (row.status === 'poll_timeout' ||
      (row.status === 'queue_timeout' && row.error_code !== 'QUEUE_TIMEOUT_CANCELED'));

  if (canResume) {
    // 继续轮询同一个 provider task_id：不会在百炼重复创建任务，也不会重复扣费
    const result = db
      .prepare(
        `UPDATE video_tasks
         SET status = 'queued', progress = 5, error_code = NULL, error_message = NULL, error_source = NULL,
             completed_at = NULL, poll_errors = 0, last_poll_error = NULL, submitted_at = ?, updated_at = ?
         WHERE id = ? AND status = ?`,
      )
      .run(now, now, taskId, row.status);
    if (Number(result.changes) === 0) {
      throw new ApiError(409, 'TASK_STATE_CHANGED', '任务状态已变化，请刷新后重试');
    }
    const updated = getVideoTaskRow(taskId) as VideoTaskRow;
    broadcastTask(updated);
    return { task: serializeVideoTask(updated), action: 'resumed' };
  }

  if (row.status === 'submit_unknown' && !options.confirmDuplicateRisk) {
    throw new ApiError(
      409,
      'DUPLICATE_CHARGE_RISK',
      '上次提交结果未知，百炼可能已经创建任务并计费；请确认接受可能重复扣费的风险后再重试',
    );
  }

  // 原子状态占位：并发点击/重复请求只有一个能占用 submitting
  const result = db
    .prepare(
      `UPDATE video_tasks
       SET status = 'submitting', attempt = attempt + 1, provider_task_id = NULL, request_id = NULL,
           progress = 0, video_url = NULL, usage_json = NULL, error_code = NULL, error_message = NULL,
           error_source = NULL, poll_count = 0, poll_errors = 0, last_polled_at = NULL, last_poll_error = NULL,
           submitted_at = NULL, completed_at = NULL, updated_at = ?
       WHERE id = ? AND status = ?`,
    )
    .run(now, taskId, row.status);
  if (Number(result.changes) === 0) {
    throw new ApiError(409, 'TASK_STATE_CHANGED', '任务状态已变化，请刷新后重试');
  }
  const updated = getVideoTaskRow(taskId) as VideoTaskRow;
  broadcastTask(updated);
  void submitVideoTask(taskId).catch((error: unknown) => {
    console.error('[video] resubmit failed', error);
  });
  return { task: serializeVideoTask(updated), action: 'resubmitted' };
}

export function recoverInterruptedVideoTasks(): number {
  const now = Date.now();
  const result = db
    .prepare(
      `UPDATE video_tasks
       SET status = 'submit_unknown', error_code = 'SUBMIT_INTERRUPTED',
           error_message = ?, error_source = 'local', completed_at = ?, updated_at = ?
       WHERE status = 'submitting'`,
    )
    .run(
      '服务重启时任务仍处于提交中，无法确认百炼是否已创建任务。为避免重复扣费不会自动重新提交，请先到百炼控制台核实后手动重试。',
      now,
      now,
    );
  return Number(result.changes);
}

let polling = false;

async function pollSingleTask(row: VideoTaskRow): Promise<void> {
  const providerTaskId = row.provider_task_id;
  if (!providerTaskId || (row.status !== 'queued' && row.status !== 'running')) {
    return;
  }
  const now = Date.now();
  const submittedAt = row.submitted_at ?? row.created_at;
  const elapsed = now - submittedAt;
  const pollCount = row.poll_count + 1;

  try {
    const snapshot = await fetchBailianVideoTask(providerTaskId);
    const taskStatus = snapshot.taskStatus.toUpperCase();

    if (taskStatus === 'PENDING') {
      if (elapsed >= config.video.queueTimeoutMs) {
        // 排队超时：仅 PENDING 可取消，先尝试取消，取消成功则不会进入计费执行
        let cancelNote = '';
        let canceled = false;
        try {
          await cancelBailianVideoTask(providerTaskId);
          canceled = true;
          cancelNote = '已调用百炼取消任务接口。';
        } catch (error) {
          cancelNote = `调用取消接口失败：${error instanceof Error ? error.message : String(error)}。`;
        }
        updateTaskFields(row.id, {
          status: canceled ? 'failed' : 'queue_timeout',
          progress: row.progress,
          error_code: canceled ? 'QUEUE_TIMEOUT_CANCELED' : 'QUEUE_TIMEOUT',
          error_message: `任务持续排队超过 ${formatWait(config.video.queueTimeoutMs)}（task_status=PENDING）。${cancelNote}${
            canceled ? '可点击重试重新提交。' : '任务可能仍会执行，可点击重试继续查询同一任务（不会重复创建/扣费）。'
          }`,
          error_source: 'timeout',
          completed_at: now,
          poll_count: pollCount,
          last_polled_at: now,
          poll_errors: 0,
          last_poll_error: null,
        });
        refreshAndBroadcast(row.id);
        return;
      }
      const progress = estimateQueuedProgress(elapsed);
      const changed = progress !== row.progress || row.poll_errors > 0 || Boolean(row.last_poll_error);
      updateTaskFields(row.id, {
        status: 'queued',
        progress,
        poll_count: pollCount,
        last_polled_at: now,
        poll_errors: 0,
        last_poll_error: null,
        submitted_at: submittedAt,
      });
      if (changed) {
        refreshAndBroadcast(row.id);
      }
      return;
    }

    if (taskStatus === 'RUNNING') {
      if (elapsed >= config.video.pollTimeoutMs) {
        updateTaskFields(row.id, {
          status: 'poll_timeout',
          progress: row.progress,
          error_code: 'POLL_TIMEOUT',
          error_message: `任务处理超过 ${formatWait(config.video.pollTimeoutMs)} 仍未完成（task_status=RUNNING），已停止轮询。task_id 已保留，可点击“继续查询”恢复轮询同一任务（不会重复扣费）。`,
          error_source: 'timeout',
          completed_at: now,
          poll_count: pollCount,
          last_polled_at: now,
          poll_errors: 0,
          last_poll_error: null,
        });
        refreshAndBroadcast(row.id);
        return;
      }
      const progress = estimateRunningProgress(elapsed);
      const changed = progress !== row.progress || row.poll_errors > 0 || Boolean(row.last_poll_error);
      updateTaskFields(row.id, {
        status: 'running',
        progress,
        poll_count: pollCount,
        last_polled_at: now,
        poll_errors: 0,
        last_poll_error: null,
        submitted_at: submittedAt,
      });
      if (changed) {
        refreshAndBroadcast(row.id);
      }
      return;
    }

    if (taskStatus === 'SUCCEEDED') {
      if (!snapshot.videoUrl) {
        updateTaskFields(row.id, {
          status: 'failed',
          error_code: 'RESULT_MISSING_URL',
          error_message: '百炼返回 task_status=SUCCEEDED，但响应中缺少 output.video_url',
          error_source: 'api',
          completed_at: now,
          poll_count: pollCount,
          last_polled_at: now,
        });
        refreshAndBroadcast(row.id);
        return;
      }
      updateTaskFields(row.id, {
        status: 'succeeded',
        progress: 100,
        video_url: snapshot.videoUrl,
        usage_json: JSON.stringify(snapshot.usage ?? null),
        error_code: null,
        error_message: null,
        error_source: null,
        completed_at: now,
        poll_count: pollCount,
        last_polled_at: now,
        poll_errors: 0,
        last_poll_error: null,
      });
      refreshAndBroadcast(row.id);
      return;
    }

    if (taskStatus === 'FAILED') {
      updateTaskFields(row.id, {
        status: 'failed',
        error_code: snapshot.code ?? 'TASK_FAILED',
        error_message: snapshot.message ?? '百炼任务执行失败，未返回错误详情',
        error_source: 'api',
        completed_at: now,
        poll_count: pollCount,
        last_polled_at: now,
      });
      refreshAndBroadcast(row.id);
      return;
    }

    if (taskStatus === 'CANCELED') {
      updateTaskFields(row.id, {
        status: 'cancelled',
        error_code: 'TASK_CANCELED',
        error_message: '百炼任务已取消（CANCELED），如需继续请重新提交',
        error_source: 'api',
        completed_at: now,
        poll_count: pollCount,
        last_polled_at: now,
      });
      refreshAndBroadcast(row.id);
      return;
    }

    if (taskStatus === 'UNKNOWN') {
      updateTaskFields(row.id, {
        status: 'failed',
        error_code: 'TASK_UNKNOWN',
        error_message: '任务不存在或状态未知（task_status=UNKNOWN，task_id 有效期 24 小时）',
        error_source: 'api',
        completed_at: now,
        poll_count: pollCount,
        last_polled_at: now,
      });
      refreshAndBroadcast(row.id);
      return;
    }

    // 未识别的状态：按一次轮询异常记录，继续观察
    const pollErrors = row.poll_errors + 1;
    const message = `百炼返回未识别的任务状态：${snapshot.taskStatus}`;
    if (pollErrors >= config.video.maxConsecutivePollErrors || elapsed >= config.video.pollTimeoutMs) {
      updateTaskFields(row.id, {
        status: 'poll_timeout',
        error_code: 'POLL_UNKNOWN_STATUS',
        error_message: `${message}（连续 ${pollErrors} 次），已停止轮询；task_id 已保留，可点击“继续查询”恢复轮询。`,
        error_source: 'api',
        completed_at: now,
        poll_count: pollCount,
        last_polled_at: now,
        poll_errors: pollErrors,
        last_poll_error: message,
      });
    } else {
      updateTaskFields(row.id, {
        poll_count: pollCount,
        last_polled_at: now,
        poll_errors: pollErrors,
        last_poll_error: message,
      });
    }
    refreshAndBroadcast(row.id);
  } catch (error) {
    const err =
      error instanceof VideoProviderError
        ? error
        : new VideoProviderError(`查询任务出现未知错误：${error instanceof Error ? error.message : String(error)}`, {
            kind: 'network',
            ambiguous: false,
          });

    if (err.kind === 'http' && err.httpStatus === 404) {
      updateTaskFields(row.id, {
        status: 'failed',
        error_code: err.code ?? 'TASK_UNKNOWN',
        error_message: `${err.message}（task_id 可能不存在或已超过 24 小时有效期）`,
        error_source: 'api',
        completed_at: now,
        poll_count: pollCount,
        last_polled_at: now,
      });
      refreshAndBroadcast(row.id);
      return;
    }

    if (err.kind === 'config') {
      updateTaskFields(row.id, {
        status: 'failed',
        error_code: 'VIDEO_API_KEY_NOT_CONFIGURED',
        error_message: err.message,
        error_source: 'local',
        completed_at: now,
        poll_count: pollCount,
        last_polled_at: now,
      });
      refreshAndBroadcast(row.id);
      return;
    }

    const pollErrors = row.poll_errors + 1;
    const errorSource = err.kind === 'timeout' ? 'timeout' : err.kind === 'network' ? 'network' : 'api';
    if (elapsed >= config.video.pollTimeoutMs || pollErrors >= config.video.maxConsecutivePollErrors) {
      const reason =
        elapsed >= config.video.pollTimeoutMs
          ? `轮询总时长超过 ${formatWait(config.video.pollTimeoutMs)}`
          : `连续 ${pollErrors} 次查询任务失败`;
      updateTaskFields(row.id, {
        status: 'poll_timeout',
        error_code: elapsed >= config.video.pollTimeoutMs ? 'POLL_TIMEOUT' : 'POLL_NETWORK_ERROR',
        error_message: `${reason}：${err.message}。已停止轮询，task_id 已保留，可点击“继续查询”恢复轮询同一任务（不会重复创建/扣费）。`,
        error_source: errorSource,
        completed_at: now,
        poll_count: pollCount,
        last_polled_at: now,
        poll_errors: pollErrors,
        last_poll_error: err.message,
      });
    } else {
      updateTaskFields(row.id, {
        poll_count: pollCount,
        last_polled_at: now,
        poll_errors: pollErrors,
        last_poll_error: err.message,
      });
    }
    refreshAndBroadcast(row.id);
  }
}

export async function pollVideoTasksOnce(): Promise<void> {
  if (polling) {
    return;
  }
  polling = true;
  try {
    const rows = db
      .prepare(
        "SELECT * FROM video_tasks WHERE status IN ('queued', 'running') AND provider_task_id IS NOT NULL ORDER BY created_at ASC",
      )
      .all() as unknown as VideoTaskRow[];
    for (const row of rows) {
      await pollSingleTask(row);
    }
  } finally {
    polling = false;
  }
}

let workerTimer: NodeJS.Timeout | undefined;
let startupTimer: NodeJS.Timeout | undefined;

export function startVideoWorker(): { recovered: number } {
  const recovered = recoverInterruptedVideoTasks();
  if (workerTimer) {
    return { recovered };
  }
  const tick = () => {
    void pollVideoTasksOnce().catch((error: unknown) => {
      console.error('[video] poll tick failed', error);
    });
  };
  startupTimer = setTimeout(tick, Math.min(500, config.video.pollIntervalMs));
  workerTimer = setInterval(tick, config.video.pollIntervalMs);
  workerTimer.unref?.();
  startupTimer.unref?.();
  return { recovered };
}

export function stopVideoWorker(): void {
  if (workerTimer) {
    clearInterval(workerTimer);
    workerTimer = undefined;
  }
  if (startupTimer) {
    clearTimeout(startupTimer);
    startupTimer = undefined;
  }
}
