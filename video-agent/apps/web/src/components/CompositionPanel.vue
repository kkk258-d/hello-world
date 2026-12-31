<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import {
  activeComposition,
  compositionAllowPartial,
  compositionAspectRatio,
  compositionError,
  compositionMeta,
  compositionMusicId,
  compositionSubtitles,
  compositionTransition,
  compositions,
  creatingComposition,
  createCompositionForStoryboard,
  loadCompositionMeta,
  retryCompositionById,
  retryingCompositionIds,
  type Composition,
  type CompositionPhase,
  type CompositionStatus,
} from '../stores/composition';
import { storyboard, videoTasks, type AspectRatio } from '../stores/video';
import { assets } from '../stores/workspace';

const expandedLogIds = ref<string[]>([]);

const STATUS_LABELS: Record<CompositionStatus, string> = {
  queued: '排队中',
  processing: '合成中',
  succeeded: '已完成',
  failed: '合成失败',
};

const PHASE_LABELS: Record<CompositionPhase, string> = {
  queued: '等待开始',
  downloading: '下载镜头',
  composing: 'FFmpeg 合成中',
  finalizing: '封装输出',
  done: '已完成',
};

const audioAssets = computed(() => assets.value.filter((asset) => asset.kind === 'audio'));
const shownCompositions = computed(() => compositions.value.slice(0, 30));

// 当前分镜每个镜头最新的视频任务
interface ShotStatus {
  shotId: string;
  index: number;
  title: string;
  ready: boolean;
  reason: string | null;
}

const TASK_STATUS_TEXT: Record<string, string> = {
  submitting: '提交中',
  queued: '排队中',
  running: '生成中',
  failed: '失败',
  cancelled: '已取消',
  submit_unknown: '提交结果未知',
  queue_timeout: '排队超时',
  poll_timeout: '轮询超时',
};

const shotStatuses = computed<ShotStatus[]>(() => {
  const current = storyboard.value;
  if (!current) {
    return [];
  }
  const latestByShot = new Map<string, (typeof videoTasks.value)[number]>();
  for (const task of videoTasks.value) {
    if (task.storyboardId !== current.id) {
      continue;
    }
    const existing = latestByShot.get(task.shotId);
    if (!existing || task.createdAt >= existing.createdAt) {
      latestByShot.set(task.shotId, task);
    }
  }
  return current.shots.map((shot) => {
    const task = latestByShot.get(shot.id);
    if (!task) {
      return { shotId: shot.id, index: shot.index, title: shot.title, ready: false, reason: '未创建视频任务' };
    }
    if (task.status === 'succeeded' && task.videoUrl) {
      return { shotId: shot.id, index: shot.index, title: shot.title, ready: true, reason: null };
    }
    if (task.status === 'succeeded') {
      return { shotId: shot.id, index: shot.index, title: shot.title, ready: false, reason: '任务缺少视频地址' };
    }
    return {
      shotId: shot.id,
      index: shot.index,
      title: shot.title,
      ready: false,
      reason: `任务状态：${TASK_STATUS_TEXT[task.status] ?? task.status}`,
    };
  });
});

const missingShots = computed(() => shotStatuses.value.filter((item) => !item.ready));
const readyCount = computed(() => shotStatuses.value.filter((item) => item.ready).length);
const isConfirmed = computed(() => storyboard.value?.status === 'confirmed');
const ffmpegMissing = computed(() => !compositionMeta.value.ffmpegAvailable || !compositionMeta.value.ffprobeAvailable);

const blockReason = computed(() => {
  if (!storyboard.value) {
    return '请先生成并确认分镜';
  }
  if (!isConfirmed.value) {
    return '请先确认分镜并等待视频任务完成';
  }
  if (missingShots.value.length > 0 && !compositionAllowPartial.value) {
    return '存在缺失镜头，请先重试失败任务，或勾选“跳过缺失镜头”';
  }
  if (readyCount.value === 0) {
    return '还没有已成功生成的镜头可供合成';
  }
  if (activeComposition.value) {
    return '已有合成任务正在进行，请等待完成';
  }
  return null;
});

const canCreate = computed(() => !blockReason.value && !creatingComposition.value);

function compositionAspectLabel(comp: Composition): string {
  if (comp.aspectRatio === '16:9') {
    return '16:9';
  }
  if (comp.aspectRatio === '9:16') {
    return '9:16';
  }
  return '1:1';
}

function statusLabel(comp: Composition): string {
  if (comp.status === 'processing') {
    return `${PHASE_LABELS[comp.phase]} ${comp.progress}%`;
  }
  return STATUS_LABELS[comp.status] ?? comp.status;
}

function onCreate(): void {
  const current = storyboard.value;
  if (!current || !canCreate.value) {
    return;
  }
  void createCompositionForStoryboard(current.id);
}

function onRetry(comp: Composition): void {
  void retryCompositionById(comp.id);
}

function isRetrying(id: string): boolean {
  return retryingCompositionIds.value.includes(id);
}

function toggleLog(id: string): void {
  if (expandedLogIds.value.includes(id)) {
    expandedLogIds.value = expandedLogIds.value.filter((item) => item !== id);
  } else {
    expandedLogIds.value = [...expandedLogIds.value, id];
  }
}

function isLogExpanded(id: string): boolean {
  return expandedLogIds.value.includes(id);
}

function formatTime(ts: number | null): string {
  if (!ts) {
    return '-';
  }
  const date = new Date(ts);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) {
    return '-';
  }
  if (seconds < 60) {
    return `${seconds.toFixed(1)} 秒`;
  }
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return `${minutes} 分 ${rest} 秒`;
}

function formatSize(bytes: number | null): string {
  if (!bytes) {
    return '-';
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function resolutionText(comp: Composition): string {
  return `${comp.width}×${comp.height}（${compositionAspectLabel(comp)}）`;
}

function aspectOptionLabel(ratio: AspectRatio): string {
  const res = compositionMeta.value.limits.resolutions[ratio];
  return res ? `${ratio}（${res}）` : ratio;
}

onMounted(() => {
  // 页面挂载时 App.vue 已请求 meta；这里只补齐组件独立挂载的情况
  if (!compositionMeta.value.ffmpegAvailable && !compositionError.value) {
    void loadCompositionMeta().catch(() => undefined);
  }
});
</script>

<template>
  <div class="comp-panel">
    <div class="sb-section-title">最终视频合成（FFmpeg）</div>

    <div v-if="ffmpegMissing" class="config-warning">
      未检测到可用的 FFmpeg / ffprobe（当前命令：<code>{{ compositionMeta.ffmpegPath }}</code>）。
      请先安装完整版 FFmpeg 并加入 PATH，或在 .env 中配置 <code>FFMPEG_PATH</code> / <code>FFPROBE_PATH</code> 后重启后端；否则合成会失败并提示安装。
    </div>

    <div class="comp-options">
      <label class="comp-field">
        <span class="comp-label">画幅</span>
        <select v-model="compositionAspectRatio" class="sb-input" :disabled="creatingComposition">
          <option value="">跟随分镜（{{ storyboard?.shots[0]?.aspectRatio ?? '16:9' }}）</option>
          <option v-for="ratio in compositionMeta.limits.aspectRatios" :key="ratio" :value="ratio">
            {{ aspectOptionLabel(ratio) }}
          </option>
        </select>
      </label>

      <label class="comp-field">
        <span class="comp-label">转场</span>
        <select v-model="compositionTransition" class="sb-input" :disabled="creatingComposition">
          <option value="fade">淡入淡出（约 0.5 秒）</option>
          <option value="none">无转场（直接拼接）</option>
        </select>
      </label>

      <label class="comp-field comp-field--wide">
        <span class="comp-label">背景音乐</span>
        <select v-model="compositionMusicId" class="sb-input" :disabled="creatingComposition">
          <option value="">不加背景音乐</option>
          <option v-for="asset in audioAssets" :key="asset.id" :value="asset.id">
            {{ asset.originalName }}
          </option>
        </select>
        <span v-if="audioAssets.length === 0" class="sb-hint">暂无音频素材，可在右侧素材区上传 mp3 / wav / m4a / ogg</span>
      </label>

      <div class="comp-checks">
        <label class="comp-check">
          <input v-model="compositionSubtitles" type="checkbox" :disabled="creatingComposition" />
          <span>添加字幕（取每个镜头的分镜描述，自动换行，UTF-8 编码，字体 {{ compositionMeta.subtitleFont }}）</span>
        </label>
        <label v-if="missingShots.length > 0" class="comp-check comp-check--warn">
          <input v-model="compositionAllowPartial" type="checkbox" :disabled="creatingComposition" />
          <span>跳过缺失镜头，仅用已成功镜头合成（缺少 {{ missingShots.length }} 个）</span>
        </label>
      </div>
    </div>

    <div v-if="storyboard && missingShots.length > 0" class="comp-missing">
      <div class="comp-missing-title">以下镜头暂时没有可用视频：</div>
      <ul>
        <li v-for="item in missingShots" :key="item.shotId">
          镜头 {{ item.index }}「{{ item.title }}」— {{ item.reason }}
        </li>
      </ul>
      <div class="sb-hint">可在上方等待任务完成或重试失败任务；勾选“跳过缺失镜头”会仅拼接已成功镜头。</div>
    </div>

    <div v-if="compositionError" class="sb-error-banner">{{ compositionError }}</div>

    <div class="comp-create-bar">
      <button class="primary-button" type="button" :disabled="!canCreate" @click="onCreate">
        {{
          creatingComposition
            ? '正在创建合成任务…'
            : `合成最终视频（${compositionAllowPartial ? readyCount : storyboard?.shots.length ?? 0} 个镜头）`
        }}
      </button>
      <span class="sb-hint">{{ blockReason ?? '合成在后台排队执行，进度会实时推送到下方列表，完成后可预览和下载 MP4' }}</span>
    </div>

    <div class="comp-list">
      <div v-if="shownCompositions.length === 0" class="sb-empty">还没有合成记录。确认分镜并生成视频后，点击上方按钮开始最终合成。</div>

      <div v-for="comp in shownCompositions" :key="comp.id" class="vt-card comp-card" :data-status="comp.status">
        <div class="vt-head">
          <div class="vt-title">
            <span class="vt-shot-title" :title="comp.storyboardTitle">{{ comp.storyboardTitle || '未命名分镜' }}</span>
            <span v-if="storyboard && comp.storyboardId !== storyboard.id" class="vt-history">历史分镜</span>
          </div>
          <span class="vt-status" :data-status="comp.status">{{ statusLabel(comp) }}</span>
        </div>

        <div class="vt-progress">
          <div class="vt-progress-bar">
            <div
              class="vt-progress-fill"
              :class="{ 'vt-progress-fill--error': comp.status === 'failed' }"
              :style="{ width: `${Math.max(0, Math.min(100, comp.progress))}%` }"
            ></div>
          </div>
          <span class="vt-progress-text">{{ comp.progress }}%</span>
        </div>

        <div class="vt-meta">
          <span>{{ comp.shots.length }} 个镜头</span>
          <span>{{ resolutionText(comp) }}</span>
          <span>字幕：{{ comp.subtitlesEnabled ? '开启' : '关闭' }}</span>
          <span>转场：{{ comp.transition === 'fade' ? '淡入淡出' : '无' }}</span>
          <span>音乐：{{ comp.musicName ?? '无' }}</span>
          <span v-if="comp.durationSec !== null">时长 {{ formatDuration(comp.durationSec) }}</span>
          <span v-if="comp.fileSize">文件 {{ formatSize(comp.fileSize) }}</span>
          <span>创建于 {{ formatTime(comp.createdAt) }}</span>
          <span v-if="comp.completedAt">完成于 {{ formatTime(comp.completedAt) }}</span>
        </div>

        <div v-if="comp.status === 'queued'" class="vt-note">已进入合成队列，等待前一个任务完成后开始…</div>
        <div v-else-if="comp.status === 'processing'" class="vt-note">
          {{ PHASE_LABELS[comp.phase] }}（{{ comp.progress }}%）… 可在后台运行，刷新页面后进度会自动恢复
        </div>

        <div v-if="comp.status === 'succeeded' && comp.fileUrl" class="vt-result">
          <video class="vt-video" :src="comp.fileUrl" controls preload="metadata"></video>
          <div class="vt-result-links">
            <a v-if="comp.downloadUrl" :href="comp.downloadUrl">下载 MP4</a>
            <a :href="comp.fileUrl" target="_blank" rel="noopener noreferrer">新窗口打开</a>
          </div>
        </div>

        <div v-if="comp.errorMessage" class="vt-error">
          <div class="vt-error-head">
            <span>合成失败{{ comp.errorCode ? ` [${comp.errorCode}]` : '' }}</span>
          </div>
          <div class="vt-error-text">{{ comp.errorMessage }}</div>
          <div v-if="comp.logTail" class="comp-log">
            <button class="ghost-button" type="button" @click="toggleLog(comp.id)">
              {{ isLogExpanded(comp.id) ? '收起 FFmpeg 日志' : '查看 FFmpeg 日志' }}
            </button>
            <pre v-if="isLogExpanded(comp.id)" class="comp-log-text">{{ comp.logTail }}</pre>
          </div>
        </div>

        <div v-if="comp.retryable" class="vt-actions">
          <span class="sb-hint">重新合成会按当前已成功的镜头新建一条合成记录，不会重新生成镜头</span>
          <button class="ghost-button" type="button" :disabled="isRetrying(comp.id)" @click="onRetry(comp)">
            {{ isRetrying(comp.id) ? '处理中…' : '重新合成' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
