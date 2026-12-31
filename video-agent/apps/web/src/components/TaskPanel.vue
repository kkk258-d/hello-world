<script setup lang="ts">
import { computed } from 'vue';
import type { RealtimeMessage, RealtimeStatus, RealtimeTransport } from '../composables/useRealtime';
import { activeTaskCount, failedTaskCount, succeededTaskCount, videoTasks } from '../stores/video';

const props = defineProps<{
  status: RealtimeStatus;
  transport: RealtimeTransport;
  messages: RealtimeMessage[];
}>();

const emit = defineEmits<{
  (event: 'connect-ws'): void;
  (event: 'connect-sse'): void;
}>();

const statusText = computed(() => {
  const labels = {
    connecting: '连接中',
    connected: '已连接',
    reconnecting: '重连中',
    disconnected: '未连接',
  } as const;
  return labels[props.status];
});
</script>

<template>
  <div class="panel task-panel">
    <div class="panel-header">
      <span class="panel-title">任务与实时通道</span>
      <div class="task-actions">
        <span class="status-text" :data-status="props.status">{{ statusText }}</span>
        <button class="ghost-button" type="button" @click="emit('connect-ws')">WS 重连</button>
        <button class="ghost-button" type="button" @click="emit('connect-sse')">SSE 测试</button>
      </div>
    </div>

    <div class="task-body">
      <div class="task-placeholder">
        <div class="task-row">
          <span class="task-label">实时通道</span>
          <span class="task-value">{{ props.transport === 'none' ? '等待连接' : props.transport.toUpperCase() }}</span>
        </div>
        <div class="task-stats">
          <div class="task-stat">
            <span class="task-stat-label">进行中</span>
            <span class="task-stat-value" data-tone="active">{{ activeTaskCount }}</span>
          </div>
          <div class="task-stat">
            <span class="task-stat-label">已成功</span>
            <span class="task-stat-value" data-tone="ok">{{ succeededTaskCount }}</span>
          </div>
          <div class="task-stat">
            <span class="task-stat-label">失败/超时</span>
            <span class="task-stat-value" data-tone="error">{{ failedTaskCount }}</span>
          </div>
        </div>
        <div class="task-row">
          <span class="task-label">任务总数</span>
          <span class="task-value muted">{{ videoTasks.length }} 个（详情见分镜面板）</span>
        </div>
      </div>

      <div class="realtime-log">
        <div class="realtime-log-title">实时事件日志（最新 20 条）</div>
        <div v-if="props.messages.length === 0" class="realtime-empty">暂无消息</div>
        <div v-for="(message, index) in props.messages" :key="`${message.time ?? ''}-${index}`" class="realtime-item">
          <span class="realtime-type">{{ message.type }}</span>
          <span class="realtime-text">
            {{ message.message ?? (message.type === 'video.task.updated' ? '视频任务进度已更新' : message.type) }}
          </span>
          <span v-if="message.time" class="realtime-time">{{ message.time }}</span>
        </div>
      </div>
    </div>
  </div>
</template>
