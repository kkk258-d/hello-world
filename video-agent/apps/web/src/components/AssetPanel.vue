<script setup lang="ts">
import { computed, ref } from 'vue';
import { assets, limits, uploadErrors, uploadFiles, uploadPercent, uploading, uploadingName, type AssetDto } from '../stores/workspace';

const fileInput = ref<HTMLInputElement | null>(null);
const dragging = ref(false);

const kindLabels: Record<AssetDto['kind'], string> = {
  image: '图片',
  video: '视频',
  audio: '音乐',
};

const acceptAttr = computed(() =>
  Object.values(limits.value.kinds)
    .flatMap((kind) => kind.extensions.map((ext) => `.${ext}`))
    .join(','),
);

const rulesText = computed(() =>
  Object.values(limits.value.kinds)
    .map((kind) => `${kind.label} ≤${kind.maxMB}MB（${kind.extensions.join('/')}）`)
    .join(' · '),
);

const remaining = computed(() => Math.max(0, limits.value.maxAssets - limits.value.currentCount));
const progressVisible = computed(() => uploading.value || uploadPercent.value > 0);

function openPicker(): void {
  if (uploading.value) {
    return;
  }
  fileInput.value?.click();
}

function onInputChange(event: Event): void {
  const input = event.target as HTMLInputElement;
  if (input.files && input.files.length > 0) {
    void uploadFiles(Array.from(input.files));
  }
  input.value = '';
}

function onDrop(event: DragEvent): void {
  dragging.value = false;
  const files = event.dataTransfer?.files;
  if (files && files.length > 0) {
    void uploadFiles(Array.from(files));
  }
}

function onDragOver(event: DragEvent): void {
  event.preventDefault();
  if (!uploading.value) {
    dragging.value = true;
  }
}

function onDragLeave(event: DragEvent): void {
  const current = event.currentTarget as HTMLElement | null;
  if (current && event.relatedTarget && current.contains(event.relatedTarget as Node)) {
    return;
  }
  dragging.value = false;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTime(ts: number): string {
  const date = new Date(ts);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
</script>

<template>
  <div class="panel asset-panel">
    <div class="panel-header">
      <span class="panel-title">素材区</span>
      <span class="panel-hint">已有 {{ limits.currentCount }} / {{ limits.maxAssets }} 个</span>
    </div>

    <div class="asset-body" @dragover="onDragOver" @dragleave="onDragLeave" @drop="onDrop">
      <input
        ref="fileInput"
        class="file-input-hidden"
        type="file"
        multiple
        :accept="acceptAttr"
        @change="onInputChange"
      />

      <div
        class="upload-placeholder"
        :class="{ 'upload-placeholder--dragging': dragging, 'upload-placeholder--disabled': uploading }"
        role="button"
        tabindex="0"
        @click="openPicker"
        @keydown.enter.prevent="openPicker"
        @keydown.space.prevent="openPicker"
      >
        <div class="upload-icon">+</div>
        <div class="upload-title">
          {{ uploading ? `正在上传：${uploadingName}` : dragging ? '松开鼠标开始上传' : '拖拽或点击上传素材' }}
        </div>
        <div class="upload-subtitle">{{ rulesText }}</div>
        <div class="upload-subtitle">一次最多 {{ limits.maxBatchFiles }} 个，剩余可上传 {{ remaining }} 个</div>
      </div>

      <div v-if="progressVisible" class="upload-progress">
        <div class="upload-progress-bar">
          <div class="upload-progress-fill" :style="{ width: `${uploadPercent}%` }"></div>
        </div>
        <div class="upload-progress-text">
          {{ uploading ? `${uploadingName} · ${uploadPercent}%` : `上传完成 ${uploadPercent}%` }}
        </div>
      </div>

      <ul v-if="uploadErrors.length > 0" class="upload-errors">
        <li v-for="(error, index) in uploadErrors" :key="`${index}-${error}`">{{ error }}</li>
      </ul>

      <div class="asset-list">
        <div v-if="assets.length === 0" class="asset-empty">还没有素材。上传后智能体会读取素材信息并先做分析。</div>
        <div v-for="asset in assets" :key="asset.id" class="asset-item">
          <div class="asset-thumb">
            <img v-if="asset.kind === 'image'" :src="asset.url" :alt="asset.originalName" loading="lazy" />
            <span v-else class="asset-thumb-text">{{ kindLabels[asset.kind] }}</span>
          </div>
          <div class="asset-info">
            <div class="asset-name" :title="asset.originalName">{{ asset.originalName }}</div>
            <div class="asset-meta">
              <span class="asset-kind-tag" :data-kind="asset.kind">{{ kindLabels[asset.kind] }}</span>
              <span>{{ formatSize(asset.sizeBytes) }}</span>
              <span>{{ formatTime(asset.createdAt) }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
