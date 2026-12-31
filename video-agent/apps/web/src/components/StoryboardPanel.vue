<script setup lang="ts">
import { computed, ref } from 'vue';
import CompositionPanel from './CompositionPanel.vue';
import {
  confirmStoryboard,
  confirmingStoryboard,
  generateStoryboard,
  generatingStoryboard,
  retryVideoTask,
  retryingTaskIds,
  selectedShotIds,
  storyboard,
  storyboardError,
  taskActionError,
  toggleShotSelected,
  videoConfig,
  videoTasks,
  type VideoTask,
  type VideoTaskStatus,
} from '../stores/video';

const requirement = ref('');

const STATUS_LABELS: Record<VideoTaskStatus, string> = {
  submitting: '提交中',
  queued: '排队中',
  running: '生成中',
  succeeded: '已成功',
  failed: '失败',
  cancelled: '已取消',
  submit_unknown: '提交结果未知',
  queue_timeout: '排队超时',
  poll_timeout: '轮询超时',
};

const ERROR_SOURCE_LABELS: Record<string, string> = {
  api: '百炼 API',
  network: '网络',
  timeout: '超时',
  local: '本地配置',
};

const activeStatuses: VideoTaskStatus[] = ['submitting', 'queued', 'running'];
const terminalStatuses: VideoTaskStatus[] = [
  'succeeded',
  'failed',
  'cancelled',
  'submit_unknown',
  'queue_timeout',
  'poll_timeout',
];

const isDraft = computed(() => storyboard.value?.status === 'draft');
const selectedCount = computed(() => selectedShotIds.value.length);
const allSelected = computed(() => {
  const shots = storyboard.value?.shots ?? [];
  return shots.length > 0 && selectedShotIds.value.length === shots.length;
});
const shownTasks = computed(() => videoTasks.value.slice(0, 30));

async function onGenerate(): Promise<void> {
  const text = requirement.value.trim();
  if (!text || generatingStoryboard.value) {
    return;
  }
  await generateStoryboard(text);
}

function toggleAll(): void {
  const current = storyboard.value;
  if (!current || current.status !== 'draft') {
    return;
  }
  selectedShotIds.value = allSelected.value ? [] : current.shots.map((shot) => shot.id);
}

function isShotSelected(shotId: string): boolean {
  return selectedShotIds.value.includes(shotId);
}

function onConfirm(): void {
  void confirmStoryboard();
}

function onRetry(task: VideoTask): void {
  void retryVideoTask(task);
}

function isActive(task: VideoTask): boolean {
  return activeStatuses.includes(task.status);
}

function isTerminal(task: VideoTask): boolean {
  return terminalStatuses.includes(task.status);
}

function statusLabel(status: VideoTaskStatus): string {
  return STATUS_LABELS[status] ?? status;
}

function errorSourceLabel(source: string | null): string {
  if (!source) {
    return '';
  }
  return ERROR_SOURCE_LABELS[source] ?? source;
}

function retryButtonLabel(task: VideoTask): string {
  if (retryingTaskIds.value.includes(task.id)) {
    return '处理中…';
  }
  if (task.retryMode === 'resume') {
    return '继续查询同一任务';
  }
  if (task.retryMode === 'confirm-risk') {
    return '确认风险后重试';
  }
  return task.attempt > 1 ? '再次重试' : '重试';
}

function formatTime(ts: number | null): string {
  if (!ts) {
    return '-';
  }
  const date = new Date(ts);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
</script>

<template>
  <div class="panel storyboard-panel">
    <div class="panel-header">
      <span class="panel-title">分镜与视频生成</span>
      <span class="panel-hint">
        {{ videoConfig.videoModelConfigured ? `视频模型：${videoConfig.videoModel}` : '未配置视频模型' }}
      </span>
    </div>

    <div class="storyboard-body">
      <div v-if="!videoConfig.apiKeyConfigured || !videoConfig.videoModelConfigured" class="config-warning">
        未配置
        <template v-if="!videoConfig.apiKeyConfigured">BAILIAN_API_KEY</template>
        <template v-else>BAILIAN_VIDEO_MODEL</template>
        ，确认分镜后任务会失败并记录配置错误；请在 .env 中补充后重启服务。
      </div>

      <div class="sb-form">
        <textarea
          v-model="requirement"
          class="sb-textarea"
          rows="3"
          :disabled="generatingStoryboard"
          placeholder="描述你想生成的视频内容、风格、时长和画幅，例如：30 秒国风茶饮广告，暖色调，突出茶叶与茶汤特写…"
        ></textarea>
        <div class="sb-form-actions">
          <span class="sb-hint">
            {{
              videoConfig.textModelConfigured
                ? `文本模型：${videoConfig.textModel}`
                : '未配置文本模型，将生成可编辑的本地兜底分镜'
            }}
          </span>
          <button
            class="primary-button"
            type="button"
            :disabled="!requirement.trim() || generatingStoryboard"
            @click="onGenerate"
          >
            {{ generatingStoryboard ? '生成中…' : storyboard ? '重新生成脚本与分镜' : '生成脚本与分镜' }}
          </button>
        </div>
      </div>

      <div v-if="storyboardError" class="sb-error-banner">{{ storyboardError }}</div>

      <div v-if="storyboard" class="sb-card">
        <div class="sb-card-head">
          <div class="sb-title" :title="storyboard.title">{{ storyboard.title }}</div>
          <span class="sb-badge" :data-status="storyboard.status">
            {{ storyboard.status === 'confirmed' ? '已确认' : '待确认' }}
          </span>
          <span class="sb-badge sb-badge--source" :data-source="storyboard.source">
            {{ storyboard.source === 'model' ? `模型 ${storyboard.model ?? ''}` : '本地兜底' }}
          </span>
        </div>

        <div class="sb-script">
          <div class="sb-section-title">脚本</div>
          <div class="sb-script-text">{{ storyboard.script }}</div>
        </div>

        <div class="sb-shots-head">
          <div class="sb-section-title">分镜（{{ storyboard.shots.length }} 个）</div>
          <button
            v-if="isDraft"
            class="ghost-button"
            type="button"
            @click="toggleAll"
          >
            {{ allSelected ? '取消全选' : '全选' }}
          </button>
        </div>

        <div class="sb-shots">
          <div
            v-for="shot in storyboard.shots"
            :key="shot.id"
            class="sb-shot"
            :class="{ 'sb-shot--disabled': !isDraft, 'sb-shot--unchecked': isDraft && !isShotSelected(shot.id) }"
          >
            <div class="sb-shot-head">
              <label class="sb-shot-check">
                <input
                  type="checkbox"
                  :checked="isShotSelected(shot.id)"
                  :disabled="!isDraft"
                  @change="toggleShotSelected(shot.id)"
                />
                <span class="sb-shot-index">镜头 {{ shot.index }}</span>
                <span class="sb-shot-title">{{ shot.title }}</span>
              </label>
              <div class="sb-shot-params">
                <label class="sb-param">
                  时长
                  <input
                    v-model.number="shot.durationSec"
                    class="sb-input sb-input--num"
                    type="number"
                    :min="videoConfig.limits.durationMin"
                    :max="videoConfig.limits.durationMax"
                    step="1"
                    :disabled="!isDraft"
                  />
                  秒
                </label>
                <label class="sb-param">
                  画幅
                  <select v-model="shot.aspectRatio" class="sb-input" :disabled="!isDraft">
                    <option v-for="ratio in videoConfig.limits.aspectRatios" :key="ratio" :value="ratio">
                      {{ ratio }}
                    </option>
                  </select>
                </label>
              </div>
            </div>
            <div class="sb-shot-desc">{{ shot.description }}</div>
            <textarea
              v-model="shot.prompt"
              class="sb-input sb-prompt"
              rows="2"
              :maxlength="videoConfig.limits.promptMaxLength"
              :disabled="!isDraft"
              placeholder="文生视频提示词"
            ></textarea>
            <input
              v-model="shot.negativePrompt"
              class="sb-input"
              type="text"
              :maxlength="videoConfig.limits.negativePromptMaxLength"
              :disabled="!isDraft"
              placeholder="反向提示词（可选）"
            />
          </div>
        </div>

        <div v-if="isDraft" class="sb-confirm-bar">
          <button
            class="primary-button"
            type="button"
            :disabled="confirmingStoryboard || selectedCount === 0"
            @click="onConfirm"
          >
            {{ confirmingStoryboard ? '正在提交…' : `确认分镜并生成视频（已选 ${selectedCount} 个）` }}
          </button>
          <span class="sb-hint">确认后只会为所选分镜各创建一个百炼任务，重复点击不会重复提交</span>
        </div>
        <div v-else class="sb-confirmed-note">
          分镜已确认，视频任务已提交到阿里云百炼，进度会实时推送到下方列表。
        </div>
      </div>

      <div class="sb-tasks">
        <div class="sb-section-title">视频任务（{{ videoTasks.length }}）</div>
        <div v-if="taskActionError" class="sb-error-banner">{{ taskActionError }}</div>
        <div v-if="shownTasks.length === 0" class="sb-empty">还没有视频任务。确认分镜后会在这里显示任务进度与结果。</div>

        <div v-for="task in shownTasks" :key="task.id" class="vt-card" :data-status="task.status">
          <div class="vt-head">
            <div class="vt-title">
              <span class="vt-shot-index">镜头 {{ task.shotIndex }}</span>
              <span class="vt-shot-title" :title="task.shotTitle">{{ task.shotTitle }}</span>
              <span v-if="task.attempt > 1" class="vt-attempt">第 {{ task.attempt }} 次</span>
              <span v-if="storyboard && task.storyboardId !== storyboard.id" class="vt-history">历史分镜</span>
            </div>
            <span class="vt-status" :data-status="task.status">{{ statusLabel(task.status) }}</span>
          </div>

          <div class="vt-progress">
            <div class="vt-progress-bar">
              <div
                class="vt-progress-fill"
                :class="{ 'vt-progress-fill--error': isTerminal(task) && task.status !== 'succeeded' }"
                :style="{ width: `${Math.max(0, Math.min(100, task.progress))}%` }"
              ></div>
            </div>
            <span class="vt-progress-text">
              {{ task.progress }}%{{ isActive(task) ? '（估算）' : '' }}
            </span>
          </div>

          <div class="vt-meta">
            <span v-if="task.model">模型：{{ task.model }}</span>
            <span v-if="task.providerTaskId">task_id：<code>{{ task.providerTaskId }}</code></span>
            <span v-if="task.requestId">request_id：<code>{{ task.requestId }}</code></span>
            <span>{{ task.durationSec }} 秒 · {{ task.aspectRatio }}</span>
            <span>更新于 {{ formatTime(task.updatedAt) }}</span>
          </div>

          <div v-if="task.status === 'submitting'" class="vt-note">正在向百炼提交任务…</div>

          <div v-if="isActive(task) && task.lastPollError" class="vt-warn">
            最近一次查询失败（已连续 {{ task.pollErrors }} 次）：{{ task.lastPollError }}
          </div>

          <div v-if="task.status === 'succeeded' && task.videoUrl" class="vt-result">
            <video class="vt-video" :src="task.videoUrl" controls preload="metadata"></video>
            <div class="vt-result-links">
              <a :href="task.videoUrl" target="_blank" rel="noopener noreferrer">打开视频地址</a>
              <span v-if="task.videoUrlExpiresAt" class="vt-expire">
                百炼视频地址 24 小时内有效（约至 {{ formatTime(task.videoUrlExpiresAt) }}）
              </span>
            </div>
          </div>

          <div v-if="task.errorMessage" class="vt-error">
            <div class="vt-error-head">
              <span>错误{{ task.errorCode ? ` [${task.errorCode}]` : '' }}</span>
              <span v-if="task.errorSource" class="vt-error-source">来源：{{ errorSourceLabel(task.errorSource) }}</span>
            </div>
            <div class="vt-error-text">{{ task.errorMessage }}</div>
          </div>

          <div v-if="task.retryable" class="vt-actions">
            <span v-if="task.retryMode === 'resume'" class="sb-hint">将轮询同一个 task_id，不会重新创建任务或重复扣费</span>
            <span v-else-if="task.retryMode === 'confirm-risk'" class="sb-hint sb-hint--warn">
              上次提交结果未知，重试可能重复扣费，请先到百炼控制台核实
            </span>
            <button
              class="ghost-button"
              type="button"
              :disabled="retryingTaskIds.includes(task.id)"
              @click="onRetry(task)"
            >
              {{ retryButtonLabel(task) }}
            </button>
          </div>
        </div>
      </div>

      <CompositionPanel />
    </div>
  </div>
</template>
