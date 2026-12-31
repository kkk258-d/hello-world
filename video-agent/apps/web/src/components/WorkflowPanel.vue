<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  currentWorkflow,
  currentWorkflowActive,
  currentWorkflowId,
  decideWorkflow,
  loadWorkflow,
  refreshWorkflows,
  selectWorkflow,
  startWorkflow,
  workflowApproving,
  workflowError,
  workflowLoading,
  workflowStarting,
  workflows,
  type WorkflowDto,
  type WorkflowStyle,
} from '../stores/workflows';

const STYLE_OPTIONS: Array<{ value: WorkflowStyle; name: string; desc: string }> = [
  { value: 'A', name: 'A 黄底大字', desc: '高饱和撞色、粗体标题，适合强观点输出' },
  { value: 'B', name: 'B 绿黑板', desc: '粉笔质感、手写标注，适合教程讲解' },
  { value: 'C', name: 'C 手机信息流', desc: '浅灰底色、卡片信息流，聚焦文案阅读（默认）' },
];

const draft = ref('');
const styleChoice = ref<WorkflowStyle>('C');
const rejectReason = ref('');

let pollTimer: number | undefined;

const selectedId = computed({
  get: () => currentWorkflowId.value,
  set: (value: string) => selectWorkflow(value),
});

const workflow = computed(() => currentWorkflow.value);
const status = computed(() => workflow.value?.status ?? 'queued');
const gate = computed(() => workflow.value?.gate ?? null);
const previews = computed(() => workflow.value?.artifacts.previews ?? []);
const eventsDesc = computed(() => {
  const list = workflow.value?.events ?? [];
  return list.slice(-30).reverse();
});

function formatTime(ts: number): string {
  const date = new Date(ts);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function formatSize(bytes?: number): string {
  if (!bytes) {
    return '-';
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${(bytes / 1024).toFixed(0)} KB`;
}

function optionLabel(item: WorkflowDto): string {
  const title = item.title || item.requirement.slice(0, 18);
  return `${item.statusLabel} · ${title}`;
}

async function start(): Promise<void> {
  if (!draft.value.trim() || workflowStarting.value) {
    return;
  }
  const ok = await startWorkflow(draft.value, 'C');
  if (ok) {
    draft.value = '';
    styleChoice.value = 'C';
    rejectReason.value = '';
  }
}

async function allowGate(): Promise<void> {
  const current = workflow.value;
  if (!current || !current.gate || workflowApproving.value) {
    return;
  }
  const decision =
    current.gate.gate === 'storyboard'
      ? { gate: 'storyboard' as const, allow: true, style: styleChoice.value }
      : { gate: 'video' as const, allow: true };
  const ok = await decideWorkflow(current.id, decision);
  if (ok) {
    rejectReason.value = '';
  }
}

async function rejectGate(): Promise<void> {
  const current = workflow.value;
  if (!current || !current.gate || workflowApproving.value) {
    return;
  }
  const reason = rejectReason.value.trim() || '用户拒绝，终止本次工作流';
  const ok = await decideWorkflow(current.id, {
    gate: current.gate.gate,
    allow: false,
    reason,
  });
  if (ok) {
    rejectReason.value = '';
  }
}

watch(gate, (value) => {
  if (value?.gate === 'storyboard') {
    styleChoice.value = value.defaultStyle ?? 'C';
    rejectReason.value = '';
  } else if (value?.gate === 'video') {
    rejectReason.value = '';
  }
});

onMounted(async () => {
  await refreshWorkflows();
  pollTimer = window.setInterval(() => {
    if (currentWorkflowActive.value && currentWorkflowId.value) {
      void loadWorkflow(currentWorkflowId.value);
    }
  }, 2500);
});

onBeforeUnmount(() => {
  if (pollTimer !== undefined) {
    window.clearInterval(pollTimer);
  }
});
</script>

<template>
  <div class="panel workflow-panel">
    <div class="panel-header">
      <span class="panel-title">智能体工作流</span>
      <span class="panel-hint">hf-short-video-pipeline · 固定工作流 · 2 个确认停点</span>
    </div>

    <div class="workflow-body">
      <section class="workflow-composer">
        <textarea
          v-model="draft"
          class="composer-input workflow-input"
          rows="2"
          :disabled="workflowStarting"
          placeholder="输入视频需求，例如：做一个《如何用固定工作流做短视频》的梗指南，口语化、节奏快一些…"
          @keydown.ctrl.enter="start"
        ></textarea>
        <div class="workflow-composer-row">
          <span class="workflow-composer-hint">
            脚本 → 三套风格原型 → 确认分镜 → 配音/BGM/合成 → 确认生成视频 → 渲染 → 验收
          </span>
          <button
            class="send-button"
            type="button"
            :disabled="!draft.trim() || workflowStarting"
            @click="start"
          >
            {{ workflowStarting ? '创建中…' : '发起工作流' }}
          </button>
        </div>
      </section>

      <div v-if="workflowError" class="workflow-error-banner">{{ workflowError }}</div>

      <section class="workflow-toolbar">
        <span class="workflow-toolbar-label">历史工作流</span>
        <select v-model="selectedId" class="workflow-select" :disabled="workflows.length === 0">
          <option v-if="workflows.length === 0" value="">暂无历史工作流</option>
          <option v-for="item in workflows" :key="item.id" :value="item.id">
            {{ optionLabel(item) }}
          </option>
        </select>
        <button
          class="workflow-ghost-button"
          type="button"
          :disabled="workflowLoading"
          @click="refreshWorkflows"
        >
          {{ workflowLoading ? '刷新中…' : '刷新' }}
        </button>
      </section>

      <div v-if="!workflow" class="workflow-empty">
        还没有工作流。输入一条视频需求并点击“发起工作流”，系统会按技能流程生成 6 beat 脚本和三套风格原型，然后停在“确认分镜”等待你操作。
      </div>

      <template v-else>
        <section class="workflow-summary">
          <div class="workflow-summary-head">
            <div class="workflow-summary-title">
              {{ workflow.title || '等待生成标题…' }}
            </div>
            <span class="workflow-status-badge" :data-status="status">{{ workflow.statusLabel }}</span>
          </div>
          <div class="workflow-summary-meta">
            <span>ID：{{ workflow.id.slice(0, 8) }}</span>
            <span>风格：{{ workflow.style }}</span>
            <span>创建：{{ formatTime(workflow.createdAt) }}</span>
            <span v-if="workflow.artifacts.durationSec">时长：{{ workflow.artifacts.durationSec.toFixed(2) }}s</span>
          </div>
          <div class="workflow-summary-req">需求：{{ workflow.requirement }}</div>
        </section>

        <div v-if="workflow.error" class="workflow-error-banner">
          <strong>工作流失败：</strong>{{ workflow.error }}
        </div>

        <section class="workflow-section">
          <div class="workflow-section-title">执行步骤</div>
          <ol class="workflow-steps">
            <li
              v-for="(step, index) in workflow.steps"
              :key="step.key"
              class="workflow-step"
              :data-status="step.status"
            >
              <span class="workflow-step-index">{{ index + 1 }}</span>
              <div class="workflow-step-body">
                <div class="workflow-step-title">{{ step.title }}</div>
                <div v-if="step.detail" class="workflow-step-detail">{{ step.detail }}</div>
              </div>
              <span class="workflow-step-status">{{ step.status }}</span>
            </li>
          </ol>
        </section>

        <section v-if="workflow.beats.length > 0" class="workflow-section">
          <div class="workflow-section-title">6 beat 脚本与分镜</div>
          <div class="workflow-beats">
            <article v-for="beat in workflow.beats" :key="beat.index" class="workflow-beat">
              <div class="workflow-beat-head">
                <span class="workflow-beat-index">{{ String(beat.index).padStart(2, '0') }}</span>
                <span class="workflow-beat-role">{{ beat.role }}</span>
                <span v-if="beat.label" class="workflow-beat-label">{{ beat.label }}</span>
                <span v-if="beat.duration !== undefined" class="workflow-beat-time">
                  {{ beat.start?.toFixed(1) }}s · 时长 {{ beat.duration.toFixed(1) }}s
                </span>
              </div>
              <div class="workflow-beat-text">{{ beat.text }}</div>
              <div v-if="beat.visual" class="workflow-beat-visual">画面：{{ beat.visual }}</div>
            </article>
          </div>
        </section>

        <section v-if="gate" class="workflow-gate">
          <div class="workflow-gate-title">确认停点：{{ gate.title }}</div>
          <div class="workflow-gate-desc">{{ gate.description }}</div>

          <template v-if="gate.gate === 'storyboard'">
            <div v-if="workflow.artifacts.compareImage" class="workflow-compare">
              <img
                :src="workflow.artifacts.compareImage"
                alt="三套风格原型对比图"
                class="workflow-compare-image"
              />
              <a
                :href="workflow.artifacts.compareImage"
                target="_blank"
                rel="noreferrer"
                class="workflow-link"
              >
                查看原图
              </a>
            </div>
            <div class="workflow-style-options">
              <label
                v-for="option in STYLE_OPTIONS"
                :key="option.value"
                class="workflow-style-option"
                :class="{ 'workflow-style-option--active': styleChoice === option.value }"
              >
                <input v-model="styleChoice" type="radio" name="workflow-style" :value="option.value" />
                <span class="workflow-style-name">{{ option.name }}</span>
                <span class="workflow-style-desc">{{ option.desc }}</span>
              </label>
            </div>
          </template>

          <template v-if="gate.gate === 'video'">
            <div v-if="previews.length > 0" class="workflow-previews">
              <a
                v-for="(preview, index) in previews"
                :key="preview"
                :href="preview"
                target="_blank"
                rel="noreferrer"
                class="workflow-preview-item"
              >
                <img :src="preview" :alt="`第 ${index + 1} 段预览`" />
                <span>第 {{ index + 1 }} 段</span>
              </a>
            </div>
            <div class="workflow-gate-note">
              配音已完成：{{ workflow.artifacts.audio?.length ?? 0 }} 段；合成页面已通过 HyperFrames check 与抽帧校验。
            </div>
          </template>

          <div class="workflow-gate-actions">
            <input
              v-model="rejectReason"
              class="workflow-reason-input"
              type="text"
              maxlength="500"
              placeholder="拒绝原因（可选，拒绝后会终止本次工作流）"
            />
            <div class="workflow-gate-buttons">
              <button
                class="workflow-reject-button"
                type="button"
                :disabled="workflowApproving"
                @click="rejectGate"
              >
                拒绝并终止
              </button>
              <button
                class="send-button"
                type="button"
                :disabled="workflowApproving"
                @click="allowGate"
              >
                {{
                  workflowApproving
                    ? '提交中…'
                    : gate.gate === 'storyboard'
                      ? '确认分镜，开始配音（调用真实 TTS）'
                      : '确认生成视频（开始本地渲染）'
                }}
              </button>
            </div>
          </div>
        </section>

        <section v-if="status === 'completed' && workflow.artifacts.videoUrl" class="workflow-section">
          <div class="workflow-section-title">成片</div>
          <div class="workflow-video-wrap">
            <video
              class="workflow-video"
              :src="workflow.artifacts.videoUrl"
              :poster="previews[0]"
              controls
              playsinline
            ></video>
            <div class="workflow-video-meta">
              <span>{{ workflow.artifacts.width }}×{{ workflow.artifacts.height }}</span>
              <span>{{ workflow.artifacts.durationSec?.toFixed(2) }}s</span>
              <span>{{ formatSize(workflow.artifacts.sizeBytes) }}</span>
              <a :href="workflow.artifacts.videoUrl" download class="workflow-download-link">下载 MP4</a>
            </div>
          </div>
        </section>

        <section v-if="previews.length > 0 && status === 'completed'" class="workflow-section">
          <div class="workflow-section-title">抽帧预览</div>
          <div class="workflow-previews">
            <a
              v-for="(preview, index) in previews"
              :key="preview"
              :href="preview"
              target="_blank"
              rel="noreferrer"
              class="workflow-preview-item"
            >
              <img :src="preview" :alt="`第 ${index + 1} 段预览`" />
              <span>第 {{ index + 1 }} 段</span>
            </a>
          </div>
        </section>

        <section
          v-if="workflow.artifacts.compareImage && status !== 'awaiting_storyboard'"
          class="workflow-section"
        >
          <div class="workflow-section-title">三套风格原型对比（A / B / C）</div>
          <div class="workflow-compare">
            <img
              :src="workflow.artifacts.compareImage"
              alt="三套风格原型对比图"
              class="workflow-compare-image"
            />
            <a
              :href="workflow.artifacts.compareImage"
              target="_blank"
              rel="noreferrer"
              class="workflow-link"
            >
              查看原图
            </a>
          </div>
        </section>

        <section class="workflow-section">
          <div class="workflow-section-title">执行日志（最新在前）</div>
          <div v-if="eventsDesc.length === 0" class="workflow-log-empty">暂无日志</div>
          <ul v-else class="workflow-events">
            <li v-for="(event, index) in eventsDesc" :key="`${event.time}-${index}`" class="workflow-event">
              <span class="workflow-event-time">{{ formatTime(event.time) }}</span>
              <span class="workflow-event-name">{{ event.event }}</span>
              <span class="workflow-event-message">{{ event.message }}</span>
            </li>
          </ul>
        </section>
      </template>
    </div>
  </div>
</template>
