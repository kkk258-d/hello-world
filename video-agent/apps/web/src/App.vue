<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import AssetPanel from './components/AssetPanel.vue';
import ChatPanel from './components/ChatPanel.vue';
import StoryboardPanel from './components/StoryboardPanel.vue';
import TaskPanel from './components/TaskPanel.vue';
import WorkflowPanel from './components/WorkflowPanel.vue';
import { useRealtime } from './composables/useRealtime';
import { handleCompositionRealtimeEvent, refreshComposition } from './stores/composition';
import { handleVideoRealtimeEvent, refreshVideo } from './stores/video';
import { handleRealtimeEvent, refreshWorkspace } from './stores/workspace';
import { handleWorkflowRealtimeEvent, refreshWorkflows } from './stores/workflows';

const activeCenterTab = ref<'workflow' | 'legacy'>('workflow');

const { status, transport, messages, connectWs, connectSse } = useRealtime((event) => {
  handleRealtimeEvent(event);
  handleVideoRealtimeEvent(event);
  handleCompositionRealtimeEvent(event);
  handleWorkflowRealtimeEvent(event);
});

const statusLabel = computed(() => {
  const labels = {
    connecting: '连接中…',
    connected: '实时连接已建立',
    reconnecting: '重连中…',
    disconnected: '未连接',
  } as const;
  return labels[status.value];
});

function refreshAll(): void {
  void refreshWorkspace();
  void refreshVideo();
  void refreshComposition();
  void refreshWorkflows();
}

// 断线重连成功后，从后端重新拉取消息/素材/分镜/任务，补齐断线期间错过的内容
watch(status, (value, oldValue) => {
  if (value === 'connected' && oldValue === 'reconnecting') {
    refreshAll();
  }
});

onMounted(() => {
  refreshAll();
});
</script>

<template>
  <div class="app-shell">
    <header class="app-header">
      <div class="brand">
        <span class="brand-name">Video Agent</span>
        <span class="brand-subtitle">技能工作流 · 6 beat 脚本 · 两个确认停点 · HyperFrames 渲染</span>
      </div>
      <div class="connection-badge" :data-status="status">
        <span class="connection-dot"></span>
        <span>{{ statusLabel }}</span>
        <span v-if="transport !== 'none'" class="connection-transport">{{ transport.toUpperCase() }}</span>
      </div>
    </header>

    <main class="workspace">
      <section class="chat-column" aria-label="聊天区">
        <ChatPanel />
      </section>

      <section class="storyboard-column" aria-label="智能体工作流区">
        <div class="center-column">
          <div class="center-tabs" role="tablist">
            <button
              class="center-tab"
              :class="{ 'center-tab--active': activeCenterTab === 'workflow' }"
              type="button"
              role="tab"
              :aria-selected="activeCenterTab === 'workflow'"
              @click="activeCenterTab = 'workflow'"
            >
              智能体工作流
            </button>
            <button
              class="center-tab"
              :class="{ 'center-tab--active': activeCenterTab === 'legacy' }"
              type="button"
              role="tab"
              :aria-selected="activeCenterTab === 'legacy'"
              @click="activeCenterTab = 'legacy'"
            >
              旧版：分镜 · 视频任务 · FFmpeg 合成
            </button>
          </div>
          <div class="center-tab-body">
            <WorkflowPanel v-if="activeCenterTab === 'workflow'" />
            <StoryboardPanel v-else />
          </div>
        </div>
      </section>

      <aside class="right-column">
        <section class="panel-slot" aria-label="素材区">
          <AssetPanel />
        </section>
        <section class="panel-slot" aria-label="任务区">
          <TaskPanel
            :status="status"
            :transport="transport"
            :messages="messages"
            @connect-ws="connectWs"
            @connect-sse="connectSse"
          />
        </section>
      </aside>
    </main>
  </div>
</template>
